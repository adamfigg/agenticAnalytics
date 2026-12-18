// The texting line's safety rails: who gets an answer, who gets a free canned
// reply, that the daily cap holds, and that only Twilio can call the webhook.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ClientStore } from "../clients/client_store";
import { encrypt, signToken, verifyToken, decrypt } from "../lib/secret";
import { gate } from "./gate";
import { twilioSignature, verifyTwilio } from "./twilio";
import { createInboundSmsHandler } from "./inbound";

process.env.APP_SECRET = "test-secret-that-is-long-enough-1234567890";
process.env.TWILIO_AUTH_TOKEN = "twilio-test-token";

const BASE = "https://humun.example";

function setup() {
  const store = new ClientStore(":memory:");
  const basic = store.add({ name: "Basic Bakery", phone: "+18015550001" });
  const plus = store.add({ name: "Plus Plumbing", phone: "+18015550002", plan: "plus", textQaDailyCap: 2 });
  return { store, basic, plus };
}

describe("gate", () => {
  test("unknown number gets a canned reply, not the model", () => {
    const r = gate({ client: null, question: "visitors?", takeQuestion: () => true });
    assert.equal(r.kind, "reply");
    assert.equal(r.kind === "reply" && r.reason, "unknown");
  });

  test("basic plan is told about the add-on and spends nothing", () => {
    const { store, basic } = setup();
    let spent = false;
    const r = gate({ client: store.byId(basic.id), question: "visitors?", takeQuestion: () => (spent = true) });
    assert.equal(r.kind === "reply" && r.reason, "not_on_plan");
    assert.equal(spent, false);
  });

  test("plus plan without Google Analytics gets the connect link", () => {
    const { store, plus } = setup();
    const r = gate({ client: store.byId(plus.id), question: "visitors?", connectUrl: "LINK", takeQuestion: () => true });
    assert.equal(r.kind === "reply" && r.reason, "not_connected");
    assert.match(r.kind === "reply" ? r.text : "", /LINK/);
  });

  test("daily cap holds, and resets the next day", () => {
    const { store, plus } = setup();
    assert.equal(store.takeTextQuestion(plus.id, "2026-12-18", 2), true);
    assert.equal(store.takeTextQuestion(plus.id, "2026-12-18", 2), true);
    assert.equal(store.takeTextQuestion(plus.id, "2026-12-18", 2), false);
    assert.equal(store.takeTextQuestion(plus.id, "2026-12-19", 2), true);
    store.refundTextQuestion(plus.id, "2026-12-18");
    assert.equal(store.usedToday(plus.id, "2026-12-18"), 1);
  });
});

describe("secrets", () => {
  test("signed tokens round-trip and reject tampering", () => {
    const t = signToken("client-1");
    assert.equal(verifyToken(t), "client-1");
    assert.equal(verifyToken(t.slice(0, -2) + "xx"), null);
    assert.equal(verifyToken(signToken("client-1", -10)), null);
  });

  test("refresh tokens are encrypted at rest", () => {
    const sealed = encrypt("1//refresh-token");
    assert.ok(!sealed.includes("refresh-token"));
    assert.equal(decrypt(sealed), "1//refresh-token");
  });
});

describe("twilio webhook", () => {
  test("signature verifies, and any change breaks it", () => {
    const params = { From: "+18015550002", Body: "hi" };
    const sig = twilioSignature("tok", `${BASE}/sms/inbound`, params);
    assert.equal(verifyTwilio("tok", `${BASE}/sms/inbound`, params, sig), true);
    assert.equal(verifyTwilio("tok", `${BASE}/sms/inbound`, { ...params, Body: "hj" }, sig), false);
    assert.equal(verifyTwilio("tok", `${BASE}/sms/inbound`, params, null), false);
  });

  function post(params: Record<string, string>, signed = true): Request {
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
    if (signed) headers["x-twilio-signature"] = twilioSignature("twilio-test-token", `${BASE}/sms/inbound`, params);
    return new Request("http://localhost/sms/inbound", { method: "POST", headers, body: new URLSearchParams(params) });
  }

  test("unsigned requests are refused", async () => {
    const { store } = setup();
    const h = createInboundSmsHandler({ clients: store, publicBaseUrl: BASE, send: async () => ({ ok: true }) });
    const res = await h(post({ From: "+18015550002", Body: "hi" }, false));
    assert.equal(res.status, 403);
  });

  test("a connected plus client gets a model answer; a failure refunds the question", async () => {
    const { store, plus } = setup();
    store.setGoogleToken(plus.id, encrypt("refresh"));
    store.setGaProperty(plus.id, "properties/123");

    const sent: string[] = [];
    const pending: Promise<unknown>[] = [];
    let fail = false;
    const h = createInboundSmsHandler({
      clients: store,
      publicBaseUrl: BASE,
      waitUntil: (p) => pending.push(p),
      send: async (_to, body) => (sent.push(body), { ok: true }),
      answer: async () => {
        if (fail) throw new Error("GA4 report failed: boom");
        return { text: "You had 412 visitors yesterday.", reportsRun: 1 };
      },
    });

    const res = await h(post({ From: plus.phone, Body: "How many visitors yesterday?" }));
    assert.equal(res.status, 200);
    await Promise.all(pending);
    assert.deepEqual(sent, ["You had 412 visitors yesterday."]);

    fail = true;
    await h(post({ From: plus.phone, Body: "And the day before?" }));
    await Promise.all(pending);
    assert.match(sent[1]!, /snag/);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: plus.timezone }).format(new Date());
    assert.equal(store.usedToday(plus.id, today), 1, "the failed question was handed back");
  });
});
