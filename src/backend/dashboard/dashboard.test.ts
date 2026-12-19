// The dashboard and the path into it: a new client sees the install snippet; a
// client with visits sees yesterday's findings; only known sites are counted.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ClientStore, localDate } from "../clients/client_store";
import { MemoryCounterStore, shiftDate } from "../ingest/store";
import { createSiteIngest } from "../ingest/site_ingest";
import { renderDashboard } from "./view";
import { parseFunnelInput } from "../auth/handlers";
import { focusFor, focusSentence } from "./focus";
import { adviseFor } from "./advice";
import type { Numbers } from "./metrics";

process.env.APP_SECRET = "test-secret-that-is-long-enough-1234567890";
const BASE = "https://humun.example";

function setup() {
  const clients = new ClientStore(":memory:");
  const counters = new MemoryCounterStore();
  const client = clients.add({ name: "Bakery", phone: "+18015550100", timezone: "America/Denver" });
  return { clients, counters, client, ingest: createSiteIngest(clients, counters) };
}

const beacon = (site: string, events: unknown[], ua = "Mozilla/5.0 A") =>
  new Request(`${BASE}/api/ingest`, {
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": ua, "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify({ site_id: site, events }),
  });

describe("clients", () => {
  test("each client gets its own site id and a default funnel", () => {
    const { clients, client } = setup();
    const other = clients.add({ name: "Plumber", phone: "+18015550101" });
    assert.ok(client.siteId.length >= 10);
    assert.notEqual(client.siteId, other.siteId);
    assert.notEqual(client.siteId, client.id, "the public id is not the internal id");
    assert.deepEqual(client.funnel, ["/"]);
    clients.setFunnel(client.id, ["/", "/checkout"]);
    assert.deepEqual(clients.bySiteId(client.siteId)?.funnel, ["/", "/checkout"]);
  });

  test("funnel input accepts paths or full URLs, one per line", () => {
    assert.deepEqual(parseFunnelInput("/\nhttps://bakery.test/pricing?x=1\ncheckout\n\n/checkout"), ["/", "/pricing", "/checkout"]);
  });
});

describe("ingest", () => {
  test("unknown sites are refused; known sites are counted, cross-origin", async () => {
    const { ingest, client, counters } = setup();
    assert.equal((await ingest(beacon("made-up", [{ type: "pageview", path: "/" }]))).status, 404);
    const ok = await ingest(beacon(client.siteId, [{ type: "pageview", path: "/" }]));
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get("access-control-allow-origin"), "*");
    const day = await counters.get(client.siteId, localDate(client.timezone));
    assert.equal(day?.visitors, 1);
  });
});

describe("focus", () => {
  test("questionnaire answers map to a focus", () => {
    const f = focusFor({ businessType: "bookings", goal: "fix_leaks", winWord: "booking", monthlyTarget: 40 });
    assert.equal(f?.primary, "funnel");
    assert.equal(f?.winWord, "booking");
    assert.equal(focusFor(null), null);
    assert.match(focusSentence(f), /bookings/);
  });

  test("advice puts the client's focus first and names the page", () => {
    const n = numbers({
      week: { visitors: 700, wins: 20, rate: 2.9 },
      prevWeek: { visitors: 1000, wins: 40, rate: 4 },
      funnel: [{ page: "/checkout", entered: 100, dropPct: 70, prevDropPct: 45 }],
    });
    const traffic = adviseFor(n, focusFor({ businessType: "online_store", goal: "more_visitors", winWord: "order", monthlyTarget: null })!);
    assert.equal(traffic[0]!.kpi, "visitors");
    const leaks = adviseFor(n, focusFor({ businessType: "online_store", goal: "fix_leaks", winWord: "order", monthlyTarget: null })!);
    assert.equal(leaks[0]!.kpi, "funnel");
    assert.match(leaks[0]!.text, /\/checkout/);
    assert.ok(leaks.length <= 3);
  });

  test("a steady week gives no made-up advice", () => {
    const n = numbers({ week: { visitors: 500, wins: 20, rate: 4 }, prevWeek: { visitors: 505, wins: 20, rate: 3.96 }, funnel: [] });
    assert.deepEqual(adviseFor(n, focusFor({ businessType: "leads", goal: "more_sales", winWord: "lead", monthlyTarget: null })!), []);
  });
});

function numbers(over: Partial<Numbers>): Numbers {
  return {
    today: "2026-12-18", yesterday: "2026-12-17", days: [], todaySoFar: { date: "2026-12-18", visitors: 0, wins: 0, pages: {}, sources: {} }, sources: [],
    week: { visitors: 0, wins: 0, rate: 0 }, prevWeek: { visitors: 0, wins: 0, rate: 0 },
    monthToDate: { wins: 0, daysElapsed: 17, daysInMonth: 31 }, funnel: [], movers: [], hasData: true, ...over,
  };
}

describe("dashboard", () => {
  test("a new client sees how to install the snippet and the questionnaire prompt", async () => {
    const { client, counters } = setup();
    const html = await renderDashboard({ client, counters, publicBaseUrl: BASE });
    assert.match(html, /Install HuMun on your site/);
    assert.match(html, /Answer 4 questions/);
    assert.ok(html.includes(`data-site=&quot;${client.siteId}&quot;`));
  });

  test("with visits and a focus, the focus leads and everything else follows", async () => {
    const { clients, client, counters } = setup();
    clients.setFunnel(client.id, ["/", "/order", "/thank-you"]);
    clients.setProfile(client.id, { businessType: "online_store", goal: "more_sales", winWord: "order", monthlyTarget: 200 });
    const c = clients.byId(client.id)!;
    const today = localDate(c.timezone);
    for (let back = 1; back <= 14; back++) {
      const date = shiftDate(today, -back);
      for (let v = 0; v < 40; v++) {
        const ev: { type: "pageview"; path: string }[] = [{ type: "pageview", path: "/" }];
        if (v % 2 === 0) ev.push({ type: "pageview", path: "/order" });
        if (v % 4 === 0 && (back > 7 || v % 8 === 0)) ev.push({ type: "pageview", path: "/thank-you" });
        await counters.record(c.siteId, date, createHash("sha256").update(`${back}-${v}`).digest("hex"), ev);
      }
    }
    const html = await renderDashboard({ client: c, counters, publicBaseUrl: BASE });
    const focusAt = html.indexOf("Your focus");
    const elseAt = html.indexOf("Everything else");
    assert.ok(focusAt > -1 && elseAt > focusAt, "focus comes before everything else");
    assert.match(html, /More customers/);
    assert.match(html, /Orders this week/);
    assert.match(html, /of 200 orders/);
    assert.match(html, /Do this week/);
    assert.doesNotMatch(html, /Answer 4 questions/);
  });
});
