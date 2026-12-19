// Install guides: each builder has one, the client's own snippet is filled in,
// the Shopify order pixel and order snippet produce events HuMun accepts, and
// thank-you pages with order numbers count through a "*" funnel step.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { GUIDES, renderGuide, renderGuideIndex, shopifyPixelFor, convertSnippetFor } from "./guides";
import { ClientStore, localDate } from "../clients/client_store";
import { MemoryCounterStore } from "../ingest/store";
import { createSiteIngest } from "../ingest/site_ingest";
import { stepSessions } from "../ingest/funnel_match";
import { parseFunnelInput } from "../auth/handlers";

const BASE = "https://app.humundata.com";

describe("guides", () => {
  test("every major builder has a guide, all listed on the index", () => {
    const ids = GUIDES.map((g) => g.id);
    for (const id of ["wordpress", "shopify", "wix", "squarespace", "godaddy", "other"]) assert.ok(ids.includes(id), id);
    const index = renderGuideIndex();
    for (const g of GUIDES) assert.ok(index.includes(`/setup/${g.id}`));
  });

  test("a signed-in client sees their own snippet, escaped", () => {
    const html = renderGuide(GUIDES.find((g) => g.id === "wix")!, BASE, "abc123XYZ");
    assert.ok(html.includes("data-site=&quot;abc123XYZ&quot;"));
    assert.ok(!html.includes("{SNIPPET}"));
    assert.ok(!html.includes("<script async"), "snippet is shown as text, not run");
  });

  test("signed out, it shows a placeholder and a sign-in link", () => {
    const html = renderGuide(GUIDES.find((g) => g.id === "wordpress")!, BASE, null);
    assert.match(html, /YOUR-SITE-ID/);
    assert.match(html, /Sign in/);
  });

  test("no unfilled placeholders anywhere", () => {
    for (const g of GUIDES) assert.doesNotMatch(renderGuide(g, BASE, "s1"), /\{(SNIPPET|PIXEL|CONVERT)\}/, g.id);
  });
});

describe("order tracking", () => {
  async function postLike(code: string, siteId: string, ingest: ReturnType<typeof createSiteIngest>) {
    // Pull the JSON body the pixel/snippet would send, and send it the way fetch would (text/plain).
    const body = code.match(/body: ?JSON\.stringify\((\{.*?\})\)/s)![1]!.replace(/location\.pathname/, '"/order-confirmed"');
    const json = JSON.stringify(Function(`return (${body});`)());
    return ingest(new Request(`${BASE}/api/ingest`, { method: "POST", headers: { "user-agent": "UA", "x-forwarded-for": "203.0.113.5" }, body: json }));
  }

  test("the Shopify pixel and the order snippet each count one conversion", async () => {
    const clients = new ClientStore(":memory:");
    const counters = new MemoryCounterStore();
    const c = clients.add({ name: "Shop", phone: "+18015550100" });
    const ingest = createSiteIngest(clients, counters);
    assert.equal((await postLike(shopifyPixelFor(BASE, c.siteId), c.siteId, ingest)).status, 204);
    assert.equal((await postLike(convertSnippetFor(BASE, c.siteId), c.siteId, ingest)).status, 204);
    const day = await counters.get(c.siteId, localDate(c.timezone));
    assert.equal(day?.conversions, 2);
  });

  test("a funnel step ending in * counts every matching page", () => {
    const pages = { "/checkout/order-received/101/": { sessions: 3 }, "/checkout/order-received/102/": { sessions: 2 }, "/checkout/": { sessions: 9 } };
    assert.equal(stepSessions(pages, "/checkout/order-received/*"), 5);
    assert.equal(stepSessions(pages, "/checkout/"), 9);
    assert.deepEqual(parseFunnelInput("/\n/checkout/order-received/*\n/a*b"), ["/", "/checkout/order-received/*", "/ab"]);
  });
});
