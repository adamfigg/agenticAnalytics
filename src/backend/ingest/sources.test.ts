// Visitor sources: labels are tidy, nothing personal gets through, both stores
// count them the same way, and the dashboard names the source that fell.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { normalizeSource, MAX_SOURCES_PER_DAY } from "./sources";
import { MemoryCounterStore } from "./store";
import { SqliteCounterStore } from "./sqlite_store";
import { createIngestHandler } from "./handler";
import { adviseFor } from "../dashboard/advice";
import { focusFor } from "../dashboard/focus";
import type { Numbers } from "../dashboard/metrics";

const h = (s: string) => createHash("sha256").update(s).digest("hex");

describe("normalizeSource", () => {
  test("well-known sites get friendly names", () => {
    assert.equal(normalizeSource("www.google.com"), "Google");
    assert.equal(normalizeSource("google.co.uk"), "Google");
    assert.equal(normalizeSource("l.instagram.com"), "Instagram");
    assert.equal(normalizeSource("m.facebook.com"), "Facebook");
    assert.equal(normalizeSource("t.co"), "X (Twitter)");
    assert.equal(normalizeSource("chatgpt.com"), "ChatGPT");
    assert.equal(normalizeSource("direct"), "Direct");
    assert.equal(normalizeSource("utm:newsletter"), "Email");
    assert.equal(normalizeSource("www.localblog.net"), "localblog.net");
  });

  test("anything that isn't a plain domain or tag is ignored", () => {
    assert.equal(normalizeSource("https://google.com/search?q=my+name"), null);
    assert.equal(normalizeSource("john smith"), null);
    assert.equal(normalizeSource(""), null);
    assert.equal(normalizeSource("utm:<script>"), "script", "tags are reduced to safe characters");
  });
});

for (const [name, make] of [["memory", () => new MemoryCounterStore()], ["sqlite", () => new SqliteCounterStore(":memory:")]] as const) {
  describe(`sources are counted (${name})`, () => {
    test("first pages with a source count; later pages don't", async () => {
      const store = make();
      await store.record("s", "2026-12-18", h("a"), [{ type: "pageview", path: "/", source: "www.google.com" }]);
      await store.record("s", "2026-12-18", h("b"), [{ type: "pageview", path: "/", source: "direct" }]);
      await store.record("s", "2026-12-18", h("a"), [{ type: "pageview", path: "/menu" }]);
      await store.record("s", "2026-12-18", h("c"), [{ type: "pageview", path: "/", source: "google.com" }]);
      const day = await store.get("s", "2026-12-18");
      assert.deepEqual(day?.sources, { Google: 2, Direct: 1 });
    });

    test("distinct sources per day are capped", async () => {
      const store = make();
      for (let i = 0; i < MAX_SOURCES_PER_DAY + 5; i++) {
        await store.record("s", "2026-12-18", h(String(i)), [{ type: "pageview", path: "/", source: `site${i}.com` }]);
      }
      const day = await store.get("s", "2026-12-18");
      assert.equal(Object.keys(day!.sources!).length, MAX_SOURCES_PER_DAY + 1);
      assert.equal(day!.sources!.Other, 5);
    });
  });
}

test("ingest refuses an oversized source", async () => {
  const store = new MemoryCounterStore();
  const handle = createIngestHandler({ store, today: () => "2026-12-18" });
  await handle(new Request("https://x/api/ingest", { method: "POST", body: JSON.stringify({ site_id: "s", events: [{ type: "pageview", path: "/", source: "a".repeat(200) + ".com" }] }) }));
  const day = await store.get("s", "2026-12-18");
  assert.equal(day?.pages["/"], undefined, "the event was dropped");
  assert.deepEqual(day?.sources ?? {}, {});
});

test("traffic advice names the source that fell", () => {
  const n = {
    today: "2026-12-18", yesterday: "2026-12-17", days: [], todaySoFar: { date: "", visitors: 0, wins: 0, pages: {}, sources: {} },
    week: { visitors: 500, wins: 10, rate: 2 }, prevWeek: { visitors: 800, wins: 10, rate: 1.25 },
    monthToDate: { wins: 0, daysElapsed: 17, daysInMonth: 31 }, funnel: [], movers: [], hasData: true,
    sources: [
      { name: "Google", visits: 300, prev: 320, changePct: -6 },
      { name: "Instagram", visits: 60, prev: 300, changePct: -80 },
      { name: "Direct", visits: 140, prev: 180, changePct: -22 },
    ],
  } satisfies Numbers;
  const a = adviseFor(n, focusFor({ businessType: "local", goal: "more_visitors", winWord: "call or visit", monthlyTarget: null })!);
  assert.match(a[0]!.text, /mostly from Instagram \(300 → 60\)/);
});
