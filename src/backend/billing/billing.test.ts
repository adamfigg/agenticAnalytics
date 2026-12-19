// Payments: forged webhooks are refused; Stripe's events move a client's plan;
// checkout asks Stripe for the right price and remembers who's paying.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ClientStore } from "../clients/client_store";
import { AccountStore } from "../auth/account_store";
import { Alerts } from "../ops/alerts";
import { createBillingHandlers } from "./handlers";
import { signStripe, verifyStripe } from "./stripe";
import { planPanel } from "../auth/handlers";

const BASE = "https://humun.example";
process.env.STRIPE_SECRET_KEY = "sk_test_x";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
process.env.STRIPE_PRICE_BASIC = "price_basic";
process.env.STRIPE_PRICE_PLUS = "price_plus";

function setup() {
  const clients = new ClientStore(":memory:");
  const accounts = new AccountStore(":memory:");
  const alerts = new Alerts(":memory:", { email: async () => true, sms: async () => true });
  const calls: { url: string; body: URLSearchParams }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: new URLSearchParams(String(init.body)) });
    return new Response(JSON.stringify({ url: "https://checkout.stripe.test/s/1" }), { status: 200 });
  }) as unknown as typeof fetch;
  const h = createBillingHandlers({ clients, accounts, alerts, publicBaseUrl: BASE, fetch: fakeFetch });
  const client = clients.add({ name: "Bakery", phone: "+18015550100" });
  accounts.upsertUser("g-1", "owner@bakery.test", null);
  accounts.linkClient("g-1", client.id);
  const sid = accounts.createSession("g-1");
  return { clients, alerts, h, client, sid, calls };
}

const hook = (h: ReturnType<typeof setup>["h"], event: object, secret = "whsec_test") => {
  const body = JSON.stringify(event);
  return h.webhook(new Request(`${BASE}/billing/webhook`, { method: "POST", headers: { "stripe-signature": signStripe(body, secret) }, body }));
};

describe("stripe signatures", () => {
  test("valid, forged and stale signatures", () => {
    const sig = signStripe("{}", "whsec_test", 1000);
    assert.equal(verifyStripe("{}", sig, "whsec_test", 1000), true);
    assert.equal(verifyStripe('{"x":1}', sig, "whsec_test", 1000), false);
    assert.equal(verifyStripe("{}", sig, "whsec_other", 1000), false);
    assert.equal(verifyStripe("{}", sig, "whsec_test", 1000 + 301), false, "older than five minutes");
  });
});

describe("billing", () => {
  test("checkout asks Stripe for the Plus price and tags the client", async () => {
    const { h, sid, client, calls } = setup();
    const res = await h.checkout(new Request(`${BASE}/billing/checkout`, { method: "POST", headers: { origin: BASE, cookie: `hm_session=${sid}` }, body: "plan=plus" }));
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "https://checkout.stripe.test/s/1");
    assert.equal(calls[0]!.body.get("line_items[0][price]"), "price_plus");
    assert.equal(calls[0]!.body.get("client_reference_id"), client.id);
    assert.equal(calls[0]!.body.get("customer_email"), "owner@bakery.test");
  });

  test("a forged webhook changes nothing", async () => {
    const { h, clients, client } = setup();
    const res = await hook(h, { id: "e", type: "checkout.session.completed", data: { object: { client_reference_id: client.id, customer: "cus_1" } } }, "whsec_wrong");
    assert.equal(res.status, 400);
    assert.equal(clients.byId(client.id)!.billing.status, "none");
  });

  test("subscribe to Plus, payment fails, then cancel", async () => {
    const { h, clients, client, alerts } = setup();
    await hook(h, { id: "e1", type: "checkout.session.completed", data: { object: { client_reference_id: client.id, customer: "cus_1", subscription: "sub_1" } } });
    await hook(h, { id: "e2", type: "customer.subscription.updated", data: { object: { id: "sub_1", customer: "cus_1", status: "active", items: { data: [{ price: { id: "price_plus" } }] } } } });
    let c = clients.byId(client.id)!;
    assert.equal(c.plan, "plus");
    assert.equal(c.billing.status, "active");
    assert.match(planPanel(c, null), /Plus<\/strong>, active/);

    await hook(h, { id: "e3", type: "invoice.payment_failed", data: { object: { customer: "cus_1" } } });
    c = clients.byId(client.id)!;
    assert.equal(c.billing.status, "past_due");
    assert.match(planPanel(c, null), /didn't go through/);

    await hook(h, { id: "e4", type: "customer.subscription.deleted", data: { object: { id: "sub_1", customer: "cus_1" } } });
    c = clients.byId(client.id)!;
    assert.equal(c.plan, "basic", "texting stops when the subscription ends");
    assert.equal(c.billing.status, "canceled");
    assert.ok(alerts.recent().some((a) => /cancelled/.test(a.title)));
  });
});

describe("yearly and founding", () => {
  const foundingEnv = {
    STRIPE_PRICE_BASIC_YEARLY: "price_basic_y",
    STRIPE_PRICE_PLUS_YEARLY: "price_plus_y",
    STRIPE_PRICE_BASIC_FOUNDING: "price_basic_f",
    STRIPE_PRICE_BASIC_FOUNDING_YEARLY: "price_basic_fy",
    STRIPE_PRICE_PLUS_FOUNDING: "price_plus_f",
    STRIPE_PRICE_PLUS_FOUNDING_YEARLY: "price_plus_fy",
  };
  const withEnv = async (env: Record<string, string | undefined>, fn: () => Promise<void>) => {
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    try { await fn(); } finally { for (const [k, v] of Object.entries(before)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
  };
  const checkout = (h: ReturnType<typeof setup>["h"], sid: string, body: string) =>
    h.checkout(new Request(`${BASE}/billing/checkout`, { method: "POST", headers: { origin: BASE, cookie: `hm_session=${sid}` }, body }));

  test("yearly picks the yearly price", async () => {
    await withEnv({ STRIPE_PRICE_PLUS_YEARLY: "price_plus_y" }, async () => {
      const { h, sid, calls } = setup();
      await checkout(h, sid, "plan=plus&interval=year");
      assert.equal(calls[0]!.body.get("line_items[0][price]"), "price_plus_y");
    });
  });

  test("while founding is open, checkout uses founding prices and the client keeps them", async () => {
    await withEnv(foundingEnv, async () => {
      const { h, sid, calls, clients, client } = setup();
      assert.match(planPanel(clients.byId(client.id)!, null, true, 25), /Founding member pricing/);
      assert.match(planPanel(clients.byId(client.id)!, null, true, 25), /\$49\/mo/);
      await checkout(h, sid, "plan=plus&interval=month");
      assert.equal(calls[0]!.body.get("line_items[0][price]"), "price_plus_f");
      await hook(h, { id: "e1", type: "checkout.session.completed", data: { object: { client_reference_id: client.id, customer: "cus_9", subscription: "sub_9" } } });
      await hook(h, { id: "e2", type: "customer.subscription.updated", data: { object: { id: "sub_9", customer: "cus_9", status: "active", items: { data: [{ price: { id: "price_plus_f" } }] } } } });
      const c = clients.byId(client.id)!;
      assert.equal(c.billing.founding, true);
      assert.equal(c.plan, "plus");
      assert.equal(clients.foundingCount(), 1);
    });
  });

  test("the founding offer closes at the cap", async () => {
    await withEnv({ ...foundingEnv, FOUNDING_SPOTS: "1" }, async () => {
      const { h, sid, calls, clients } = setup();
      const early = clients.add({ name: "Early", phone: "+18015550999" });
      clients.setBilling(early.id, { founding: true, status: "active" });
      await checkout(h, sid, "plan=basic&interval=month");
      assert.equal(calls[0]!.body.get("line_items[0][price]"), "price_basic", "regular price once spots are gone");
    });
  });
});
