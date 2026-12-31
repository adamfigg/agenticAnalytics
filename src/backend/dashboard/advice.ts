// "Do this week": at most three concrete actions, chosen by plain rules from
// the numbers and ordered by the client's focus. No model call, so the same
// numbers always give the same advice, and every line names the page or number
// it's based on.
import type { Focus, Kpi } from "./focus";
import type { Numbers } from "./metrics";
import { pctChange } from "./metrics";

export interface Action {
  kpi: Kpi;
  text: string;
  /** Higher first. */
  weight: number;
}

const r = (n: number) => Math.round(n);

export function adviseFor(n: Numbers, f: Focus): Action[] {
  const out: Action[] = [];
  const wins = pctChange(n.week.wins, n.prevWeek.wins);
  const visitors = pctChange(n.week.visitors, n.prevWeek.visitors);
  const rateDelta = n.week.rate - n.prevWeek.rate;

  // The step that got leakier, and by how much.
  const worse = n.funnel
    .filter((s) => s.prevDropPct !== null && s.entered >= 10)
    .map((s) => ({ ...s, rise: s.dropPct - (s.prevDropPct ?? 0) }))
    .sort((a, b) => b.rise - a.rise)[0];
  const leakiest = [...n.funnel].filter((s) => s.entered >= 10).sort((a, b) => b.dropPct - a.dropPct)[0];

  if (worse && worse.rise >= 8) {
    out.push({
      kpi: "funnel",
      weight: 90,
      text: `Open ${worse.page} on your phone and try to buy. ${r(worse.dropPct)}% of people left there this week, up from ${r(worse.prevDropPct ?? 0)}%. Something there changed or broke.`,
    });
  } else if (leakiest && leakiest.dropPct >= 60) {
    out.push({
      kpi: "funnel",
      weight: 55,
      text: `${r(leakiest.dropPct)}% of visitors leave at ${leakiest.page}. Make the next step on that page impossible to miss: one big button, fewer fields.`,
    });
  }

  if (visitors !== null && visitors <= -15) {
    out.push({
      kpi: "visitors",
      weight: 80,
      text: (() => {
        // Name the source that fell most, when one clearly did.
        const fell = n.sources.filter((x) => x.prev >= 10 && x.name !== "Direct").sort((a, b) => a.visits - a.prev - (b.visits - b.prev))[0];
        const lead = fell && fell.visits < fell.prev * 0.7
          ? `Visitors are down ${r(-visitors)}% on last week, mostly from ${fell.name} (${fell.prev} → ${fell.visits}).`
          : `Visitors are down ${r(-visitors)}% on last week.`;
        return `${lead} Check your Google Business listing and any ads are still live, then post once on your main social channel today.`;
      })(),
    });
  } else if (visitors !== null && visitors >= 15) {
    const top = n.movers.find((m) => m.changePct > 0);
    out.push({
      kpi: "visitors",
      weight: 50,
      text: `Visitors are up ${r(visitors)}%${top ? `, led by ${top.page}` : ""}. Whatever you did last week is working; do it again.`,
    });
  }

  if (rateDelta <= -0.5 && n.week.visitors >= 50) {
    out.push({
      kpi: "conversionRate",
      weight: 75,
      text: `Fewer visitors are turning into ${f.winWord}s (${n.week.rate.toFixed(1)}%, down from ${n.prevWeek.rate.toFixed(1)}%). Read your top page as a stranger would: is it obvious what to do next?`,
    });
  }

  if (wins !== null && wins <= -20 && n.prevWeek.wins >= 5) {
    out.push({
      kpi: "wins",
      weight: 85,
      text: `${f.winWord[0]!.toUpperCase()}${f.winWord.slice(1)}s are down ${r(-wins)}% on last week. Reach out to recent customers this week: a quick thank-you or offer brings people back.`,
    });
  }

  if (f.monthlyTarget && n.monthToDate.daysElapsed > 0) {
    const pace = (f.monthlyTarget * n.monthToDate.daysElapsed) / n.monthToDate.daysInMonth;
    const left = n.monthToDate.daysInMonth - n.monthToDate.daysElapsed;
    const need = Math.max(0, f.monthlyTarget - n.monthToDate.wins);
    if (n.monthToDate.wins < pace * 0.9 && left > 0) {
      out.push({
        kpi: "wins",
        weight: 70,
        text: `To hit ${f.monthlyTarget} ${f.winWord}s this month you need about ${Math.ceil(need / left)} a day for the next ${left} days. Promote your best-selling offer this week.`,
      });
    }
  }

  // Focus first: the primary goal's actions get a large boost, supporting ones a smaller one.
  const boost = (k: Kpi) => (k === f.primary ? 100 : f.supporting.includes(k) ? 30 : 0);
  return out
    .map((a) => ({ ...a, weight: a.weight + boost(a.kpi) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3);
}
