// CAN-SPAM basics: every email carries a working unsubscribe link and the
// postal address; links can't be forged; mail-app one-click works; a scanner
// that merely opens the link doesn't unsubscribe anyone.
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import { ClientStore } from "../clients/client_store";
import { createUnsubscribeHandler, unsubscribeUrl } from "./unsubscribe";
import { renderEmailHtml, emailTextFooter } from "./email_template";
import { sendEmail } from "./email";
import { BRAND } from "../lib/brand";
import type { Digest } from "../../shared/types";

process.env.APP_SECRET = "test-secret-that-is-long-enough-1234567890";
const BASE = "https://app.humundata.com";

const digest: Digest = {
  siteId: "s1", period: "2026-12-18", headline: "Checkout drop-off jumped", metrics: [], leak: null, win: null,
  narrative: "Something moved.", shouldSend: true, emailBody: "Something moved.",
};

describe("email footer", () => {
  test("HTML and text both carry the unsubscribe link and the postal address", () => {
    const url = unsubscribeUrl(BASE, "client-1");
    const html = renderEmailHtml(digest, { unsubscribeUrl: url });
    assert.ok(html.includes(url.replace(/&/g, "&amp;")));
    assert.ok(html.includes(BRAND.postalAddress));
    assert.doesNotMatch(html, /SmallBiz/);
    const text = emailTextFooter({ unsubscribeUrl: url });
    assert.ok(text.includes(url) && text.includes(BRAND.postalAddress));
  });

  test("sendEmail adds one-click unsubscribe headers", async () => {
    process.env.RESEND_API_KEY = "re_test";
    const real = globalThis.fetch;
    let body: any = null;
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
    }) as typeof fetch;
    after(() => { globalThis.fetch = real; delete process.env.RESEND_API_KEY; });
    const url = unsubscribeUrl(BASE, "client-1");
    const res = await sendEmail(digest, "owner@bakery.test", { unsubscribeUrl: url });
    assert.equal(res.ok, true);
    assert.equal(body.headers["List-Unsubscribe"], `<${url}>`);
    assert.equal(body.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.ok(body.text.includes(BRAND.postalAddress));
  });
});

describe("unsubscribe", () => {
  function setup() {
    const clients = new ClientStore(":memory:");
    const c = clients.add({ name: "Bakery", phone: "+18015550100" });
    return { clients, c, h: createUnsubscribeHandler(clients), url: unsubscribeUrl(BASE, c.id) };
  }

  test("opening the link only shows a confirm page", async () => {
    const { clients, c, h, url } = setup();
    const res = await h(new Request(url));
    assert.match(await res.text(), /Stop summary emails\?/);
    assert.equal(clients.byId(c.id)!.emailOptOut, false);
  });

  test("the button, or a mail app's one-click POST, unsubscribes", async () => {
    const { clients, c, h, url } = setup();
    const res = await h(new Request(url, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } }));
    assert.match(await res.text(), /unsubscribed/);
    assert.equal(clients.byId(c.id)!.emailOptOut, true);
  });

  test("a forged or edited link does nothing", async () => {
    const { clients, c, h } = setup();
    const other = clients.add({ name: "Plumber", phone: "+18015550101" });
    const forged = unsubscribeUrl(BASE, c.id).replace(/c=[^.]+/, `c=${Buffer.from(other.id).toString("base64url")}`);
    const res = await h(new Request(forged, { method: "POST" }));
    assert.equal(res.status, 400);
    assert.equal(clients.byId(other.id)!.emailOptOut, false);
  });
});
