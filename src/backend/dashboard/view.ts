// The client's dashboard. Built around what THEY told us matters:
//   - Your focus (~75% of the page): the goal they chose, whether it's on
//     track, why it moved, and up to three things to do this week.
//   - Everything else (~25%): what moved outside their focus, at a glance.
// All plain code over stored counters; viewing the dashboard never calls the
// model. CLAUDE.md: "our customers do not explore" — so the page tells, it
// doesn't ask them to dig.
import type { Client } from "../clients/client_store";
import type { CounterStore } from "../ingest/store";
import { buildSiteData } from "../ingest/to_site_data";
import { analyzeDay } from "../pipeline/run_daily";
import { esc } from "../server/html";
import { adviseFor } from "./advice";
import { focusFor, KPI_ORDER, type Focus, type Kpi } from "./focus";
import { computeNumbers, pctChange, type Numbers } from "./metrics";
import { GUIDES } from "./guides";

const fmt = (n: number): string => Math.round(n).toLocaleString("en-US");
const dayLabel = (iso: string): string =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Default focus until the questionnaire is answered. */
const DEFAULT: Focus = { primary: "wins", supporting: ["conversionRate", "visitors"], winWord: "sale", goalLabel: "More customers", monthlyTarget: null };

interface KpiView {
  name: string;
  value: string;
  change: string;
  /** "good" | "bad" | "flat" for colour. */
  tone: "good" | "bad" | "flat";
  series?: number[];
}

function change(now: number, before: number, unit: "pct" | "pts", lowerIsBetter = false): { text: string; tone: KpiView["tone"] } {
  const d = unit === "pts" ? now - before : pctChange(now, before);
  if (d === null) return { text: "new this week", tone: "flat" };
  const small = unit === "pts" ? Math.abs(d) < 0.3 : Math.abs(d) < 3;
  if (small) return { text: "about the same as last week", tone: "flat" };
  const up = d > 0;
  const good = lowerIsBetter ? !up : up;
  const mag = unit === "pts" ? `${Math.abs(d).toFixed(1)} pts` : `${Math.round(Math.abs(d))}%`;
  return { text: `${up ? "▲" : "▼"} ${mag} vs last week`, tone: good ? "good" : "bad" };
}

function kpiView(k: Kpi, n: Numbers, f: Focus): KpiView {
  const last14 = n.days.slice(-14);
  switch (k) {
    case "wins": {
      const c = change(n.week.wins, n.prevWeek.wins, "pct");
      return { name: `${cap(f.winWord)}s this week`, value: fmt(n.week.wins), change: c.text, tone: c.tone, series: last14.map((d) => d.wins) };
    }
    case "visitors": {
      const c = change(n.week.visitors, n.prevWeek.visitors, "pct");
      return { name: "Visitors this week", value: fmt(n.week.visitors), change: c.text, tone: c.tone, series: last14.map((d) => d.visitors) };
    }
    case "conversionRate": {
      const c = change(n.week.rate, n.prevWeek.rate, "pts");
      return {
        name: `Visitors who became ${a(f.winWord)}`,
        value: `${n.week.rate.toFixed(1)}%`,
        change: c.text,
        tone: c.tone,
        series: last14.map((d) => (d.visitors ? (d.wins / d.visitors) * 100 : 0)),
      };
    }
    case "funnel": {
      const worst = [...n.funnel].filter((s) => s.entered > 0).sort((a, b) => b.dropPct - a.dropPct)[0];
      if (!worst) return { name: "Biggest drop-off", value: "—", change: "add your funnel pages below", tone: "flat" };
      const c = worst.prevDropPct === null ? { text: "new this week", tone: "flat" as const } : change(worst.dropPct, worst.prevDropPct, "pts", true);
      return { name: `Leave at ${worst.page}`, value: `${Math.round(worst.dropPct)}%`, change: c.text, tone: c.tone };
    }
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const a = (word: string) => (/^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`);

function bars(series: number[], highlightLast = true): string {
  const max = Math.max(...series, 1);
  return `<div class="bars sm">${series
    .map((v, i) => `<i${highlightLast && i === series.length - 1 ? ' class="y"' : ""} style="height:${((v / max) * 100).toFixed(1)}%"></i>`)
    .join("")}</div>`;
}

function headline(n: Numbers, f: Focus, primary: KpiView): string {
  if (f.primary === "wins" && f.monthlyTarget) {
    const projected = n.monthToDate.daysElapsed ? (n.monthToDate.wins / n.monthToDate.daysElapsed) * n.monthToDate.daysInMonth : 0;
    const onPace = projected >= f.monthlyTarget * 0.95;
    if (n.monthToDate.wins >= f.monthlyTarget) {
      return `${fmt(n.monthToDate.wins)} ${f.winWord}s so far this month — you've already passed your goal of ${fmt(f.monthlyTarget)}. Time to set a bigger one.`;
    }
    return `${fmt(n.monthToDate.wins)} ${f.winWord}s so far this month — ${onPace ? "on pace" : "behind pace"} for your goal of ${fmt(f.monthlyTarget)} (heading for about ${fmt(projected)}).`;
  }
  return `${primary.name}: ${primary.value}, ${primary.change}.`;
}

function targetBar(n: Numbers, f: Focus): string {
  if (!f.monthlyTarget) return "";
  const pct = Math.min(100, (n.monthToDate.wins / f.monthlyTarget) * 100);
  const pace = Math.min(100, (n.monthToDate.daysElapsed / n.monthToDate.daysInMonth) * 100);
  return `<div class="goal" role="img" aria-label="${fmt(n.monthToDate.wins)} of ${fmt(f.monthlyTarget)} this month; ${Math.round(pace)}% of the month gone">
<div class="goalbar"><i style="width:${pct.toFixed(1)}%"></i><b style="left:${pace.toFixed(1)}%"></b></div>
<div class="axis"><span>${fmt(n.monthToDate.wins)} of ${fmt(f.monthlyTarget)} ${f.winWord}s</span><span>line = where you should be today</span></div></div>`;
}

function sourcesView(n: Numbers): string {
  const top = n.sources.filter((s) => s.visits > 0).slice(0, 6);
  if (top.length === 0) return "";
  const max = Math.max(...top.map((s) => s.visits), 1);
  return `<h3>Where visitors came from this week</h3><div class="steps">${top
    .map((s) => {
      const ch = s.changePct;
      const note = ch === null ? "new" : Math.abs(ch) < 10 ? "steady" : `${ch > 0 ? "up" : "down"} ${Math.round(Math.abs(ch))}%`;
      const tone = ch === null || Math.abs(ch) < 10 ? "muted" : ch > 0 ? "good" : "bad";
      return `<div class="step"><span>${esc(s.name)}</span><span class="track"><i style="width:${((s.visits / max) * 100).toFixed(1)}%"></i></span><span class="${tone}">${fmt(s.visits)} visits · ${note}</span></div>`;
    })
    .join("")}</div>`;
}

function funnelView(n: Numbers, f: Focus): string {
  if (n.funnel.length === 0) return "";
  const max = Math.max(...n.funnel.map((s) => s.entered), 1);
  return `<h3>Where people drop off this week</h3><div class="steps">${n.funnel
    .map((s) => {
      const rise = s.prevDropPct === null ? 0 : s.dropPct - s.prevDropPct;
      return `<div class="step"><span>${esc(s.page)}</span><span class="track"><i style="width:${((s.entered / max) * 100).toFixed(1)}%"></i></span><span class="${rise >= 8 ? "bad" : "muted"}">${fmt(s.entered)} reached · ${Math.round(s.dropPct)}% left${rise >= 8 ? ` (up ${Math.round(rise)} pts)` : ""}</span></div>`;
    })
    .join("")}</div><small>Ends at ${esc(a(f.winWord))}. Change these pages under "Your funnel".</small>`;
}

export interface DashboardInput {
  client: Client;
  counters: CounterStore;
  publicBaseUrl: string;
  now?: Date;
}

export async function renderDashboard({ client, counters, publicBaseUrl, now }: DashboardInput): Promise<string> {
  const base = publicBaseUrl.replace(/\/$/, "");
  const snippet = `<script async src="${base}/track.js" data-site="${client.siteId}" data-endpoint="${base}"></script>`;
  const n = await computeNumbers(client, counters, now);
  const answered = focusFor(client.profile);
  const f = answered ?? DEFAULT;

  const ask = answered
    ? ""
    : `<div class="panel callout"><p class="head">Tell HuMun what matters to you</p><p>Four quick questions, under a minute. Your dashboard and texts will focus on your goal.</p><a class="b p" href="/account/focus">Answer 4 questions</a></div>`;

  const install = `<h2>${n.hasData ? "Tracking snippet" : "Install HuMun on your site"}</h2>
<div class="panel"><p style="margin-top:0">${
    n.hasData
      ? "Your snippet is working. Here it is again for another page or template."
      : "Paste this one line just before <code>&lt;/head&gt;</code> on every page of your site. No cookie banner needed. Visits show up here within a minute."
  }</p><pre>${esc(snippet)}</pre>
<p style="margin-bottom:0">Step-by-step guides: ${GUIDES.map((g) => `<a href="/setup/${g.id}">${esc(g.name)}</a>`).join(" · ")}</p></div>`;

  if (!n.hasData) return ask + install;

  // ---- Your focus (~75%) ----
  const primary = kpiView(f.primary, n, f);
  const supporting = f.supporting.map((k) => kpiView(k, n, f));
  const actions = adviseFor(n, f);
  const focusHtml = `<section class="focus">
<p class="eyebrow">Your focus${answered ? "" : " (until you answer the questions)"}</p>
<h2 style="margin-top:4px">${esc(f.goalLabel)}</h2>
<p class="lead">${esc(headline(n, f, primary))}</p>
<div class="primary"><div><small>${esc(primary.name)}</small><b>${esc(primary.value)}</b><span class="${primary.tone}">${esc(primary.change)}</span></div>
${primary.series ? `<div>${bars(primary.series)}<div class="axis"><span>${esc(dayLabel(n.days[n.days.length - 14]!.date))}</span><span>yesterday</span></div></div>` : ""}</div>
${targetBar(n, f)}
<div class="kpis">${supporting
    .map((k) => `<div class="kpi"><small>${esc(k.name)}</small><b>${esc(k.value)}</b><span class="${k.tone}">${esc(k.change)}</span></div>`)
    .join("")}</div>
${f.primary === "funnel" || f.supporting.includes("funnel") ? funnelView(n, f) : ""}
${f.primary === "visitors" || f.supporting.includes("visitors") ? sourcesView(n) : ""}
<h3>Do this week</h3>
${
  actions.length
    ? `<ol class="todo">${actions.map((a) => `<li>${esc(a.text)}</li>`).join("")}</ol>`
    : `<p>Nothing needs fixing this week. Your numbers are steady — keep doing what you're doing.</p>`
}
</section>`;

  // ---- Everything else (~25%) ----
  const others = KPI_ORDER.filter((k) => k !== f.primary && !f.supporting.includes(k)).map((k) => kpiView(k, n, f));
  const data = await buildSiteData({ store: counters, siteId: client.siteId, period: n.yesterday, funnelOrder: client.funnel });
  const digest = data ? analyzeDay(data) : null;
  const notes: string[] = [];
  if (digest?.leak) notes.push(`<li><span class="bad">Yesterday:</span> ${esc(digest.leak.detail)}</li>`);
  if (digest?.win) notes.push(`<li><span class="good">Yesterday:</span> ${esc(digest.win.detail)}</li>`);
  for (const m of n.movers.slice(0, 3)) {
    const up = m.changePct > 0;
    notes.push(`<li>${esc(m.page)}: ${fmt(m.sessions)} visits, <span class="${up ? "good" : "bad"}">${up ? "up" : "down"} ${Math.round(Math.abs(m.changePct))}%</span> on last week</li>`);
  }
  const visitorsInFocus = f.primary === "visitors" || f.supporting.includes("visitors");
  const topSources = n.sources.filter((s) => s.visits > 0).slice(0, 4);
  const elseHtml = `<section class="else"><h2>Everything else</h2>
${!visitorsInFocus && topSources.length ? `<p>Visitors came from: ${topSources.map((s) => `${esc(s.name)} <strong>${fmt(s.visits)}</strong>`).join(" · ")}</p>` : ""}
${others.length ? `<p>${others.map((k) => `${esc(k.name)}: <strong>${esc(k.value)}</strong> <span class="${k.tone}">(${esc(k.change)})</span>`).join(" · ")}</p>` : ""}
${notes.length ? `<ul>${notes.join("")}</ul>` : "<p>Nothing else moved enough to mention.</p>"}
<p><small>Today so far: ${fmt(n.todaySoFar.visitors)} visitors, ${fmt(n.todaySoFar.wins)} ${esc(f.winWord)}s.</small></p></section>`;

  return ask + focusHtml + elseHtml + install;
}
