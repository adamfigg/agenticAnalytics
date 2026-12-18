// Alerts reach the team once per problem per hour; quiet sites are caught;
// /admin is for the team only; logs never carry full phone numbers or emails.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Alerts, THROTTLE_MS, type Notifier } from "./alerts";
import { checkQuietSites } from "./watchdog";
import { createAdminHandler, isAdmin } from "./admin";
import { mask } from "./log";
import { ClientStore, localDate } from "../clients/client_store";
import { MemoryCounterStore, shiftDate } from "../ingest/store";
import { AccountStore } from "../auth/account_store";

function fakeNotifier() {
  const sent: { kind: string; text: string }[] = [];
  const n: Notifier = {
    email: async (subject) => (sent.push({ kind: "email", text: subject }), true),
    sms: async (text) => (sent.push({ kind: "sms", text }), true),
  };
  return { n, sent };
}

describe("alerts", () => {
  test("one message per problem per hour; repeats are counted", async () => {
    let now = Date.parse("2026-12-18T10:00:00Z");
    const { n, sent } = fakeNotifier();
    const a = new Alerts(":memory:", n, () => now);
    const raise = () => a.raise({ key: "sms-send:c1", severity: "critical", title: "Answer didn't send", detail: "Twilio 30034" });
    await raise();
    await raise();
    await raise();
    assert.equal(sent.filter((s) => s.kind === "email").length, 1);
    assert.equal(sent.filter((s) => s.kind === "sms").length, 1, "critical alerts also text");
    assert.equal(a.recent()[0]!.count, 3);
    now += THROTTLE_MS + 1000;
    await raise();
    assert.equal(sent.filter((s) => s.kind === "email").length, 2, "after an hour it alerts again");
  });

  test("warnings email but don't text", async () => {
    const { n, sent } = fakeNotifier();
    const a = new Alerts(":memory:", n);
    await a.raise({ key: "connect:c1", severity: "warning", title: "Couldn't connect", detail: "x" });
    assert.deepEqual(sent.map((s) => s.kind), ["email"]);
  });

  test("a broken notifier never throws into the caller", async () => {
    const a = new Alerts(":memory:", { email: async () => { throw new Error("down"); }, sms: async () => false });
    await a.raise({ key: "k", severity: "critical", title: "t", detail: "d" });
    assert.equal(a.recent()[0]!.sentAt, null);
  });
});

describe("watchdog", () => {
  test("flags a site that went quiet, not one that's always quiet", async () => {
    const clients = new ClientStore(":memory:");
    const counters = new MemoryCounterStore();
    const busy = clients.add({ name: "Busy", phone: "+18015550001" });
    const never = clients.add({ name: "Never", phone: "+18015550002" });
    const today = localDate(busy.timezone);
    for (const back of [2, 3, 4]) {
      await counters.record(busy.siteId, shiftDate(today, -back), createHash("sha256").update(String(back)).digest("hex"), [{ type: "pageview", path: "/" }]);
    }
    const { n } = fakeNotifier();
    const alerts = new Alerts(":memory:", n);
    const quiet = await checkQuietSites(clients, counters, alerts);
    assert.deepEqual(quiet, [busy.id]);
    assert.ok(!quiet.includes(never.id));
    assert.match(alerts.recent()[0]!.title, /Busy's site stopped/);
  });
});

describe("admin", () => {
  test("only ADMIN_EMAILS can open it", async () => {
    process.env.ADMIN_EMAILS = "Owner@HuMunData.com, partner@humundata.com";
    assert.equal(isAdmin("owner@humundata.com"), true);
    assert.equal(isAdmin("someone@else.com"), false);

    const clients = new ClientStore(":memory:");
    const accounts = new AccountStore(":memory:");
    clients.add({ name: "Bakery", phone: "+18015550123" });
    const h = createAdminHandler({ clients, accounts, counters: new MemoryCounterStore(), alerts: new Alerts(":memory:", fakeNotifier().n) });
    accounts.upsertUser("g-admin", "partner@humundata.com", null);
    accounts.upsertUser("g-client", "client@bakery.test", null);
    const as = (sub: string) => h(new Request("https://x/admin", { headers: { cookie: `hm_session=${accounts.createSession(sub)}` } }));

    assert.equal((await as("g-client")).status, 404);
    const ok = await as("g-admin");
    assert.equal(ok.status, 200);
    const html = await ok.text();
    assert.match(html, /Bakery/);
    assert.doesNotMatch(html, /5550123/, "phone numbers are masked");
  });

  test("mask hides most of a phone number or email", () => {
    assert.equal(mask("+18015550123"), "+1•••••0123");
    assert.equal(mask("owner@bakery.com"), "o•••@bakery.com");
  });
});
