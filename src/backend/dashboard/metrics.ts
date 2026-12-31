// The numbers behind the dashboard, computed from stored daily counters.
// Weeks, not single days: one quiet Tuesday is noise to a small business; a
// week against the week before is something an owner can act on.
import type { Client } from "../clients/client_store";
import { localDate } from "../clients/client_store";
import type { CounterStore } from "../ingest/store";
import { shiftDate } from "../ingest/store";
import type { DayCounters } from "../ingest/counters";
import { stepSessions } from "../ingest/funnel_match";

export interface Day {
  date: string;
  visitors: number;
  wins: number;
  pages: Record<string, { views: number; sessions: number }>;
  sources: Record<string, number>;
}

export interface FunnelStep {
  page: string;
  entered: number;
  /** % of those who reached this step and left before the next. */
  dropPct: number;
  prevDropPct: number | null;
}

export interface Numbers {
  today: string;
  yesterday: string;
  /** Oldest first: 28 complete days ending yesterday. */
  days: Day[];
  todaySoFar: Day;
  week: { visitors: number; wins: number; rate: number };
  prevWeek: { visitors: number; wins: number; rate: number };
  monthToDate: { wins: number; daysElapsed: number; daysInMonth: number };
  funnel: FunnelStep[];
  /** Where visits came from this week vs last, biggest first. */
  sources: { name: string; visits: number; prev: number; changePct: number | null }[];
  /** Pages whose sessions changed most this week vs last, biggest moves first. */
  movers: { page: string; sessions: number; prev: number; changePct: number }[];
  hasData: boolean;
}

function winsOf(d: DayCounters | undefined, funnel: string[]): number {
  if (!d) return 0;
  if (d.conversions > 0) return d.conversions;
  const last = funnel[funnel.length - 1];
  return funnel.length > 1 && last ? stepSessions(d.pages, last) : 0;
}

function toDay(date: string, d: DayCounters | undefined, funnel: string[]): Day {
  const pages: Day["pages"] = {};
  for (const [p, c] of Object.entries(d?.pages ?? {})) pages[p] = { views: c.views, sessions: c.sessions };
  return { date, visitors: d?.visitors ?? 0, wins: winsOf(d, funnel), pages, sources: { ...(d?.sources ?? {}) } };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const rate = (wins: number, visitors: number) => (visitors > 0 ? (wins / visitors) * 100 : 0);
export const pctChange = (now: number, before: number): number | null => (before > 0 ? ((now - before) / before) * 100 : null);

function funnelOver(days: Day[], funnel: string[]): number[] {
  return funnel.map((p) => sum(days.map((d) => stepSessions(d.pages, p))));
}

function drops(entered: number[]): number[] {
  return entered.map((n, i) => (i === entered.length - 1 || n === 0 ? 0 : Math.max(0, ((n - (entered[i + 1] ?? 0)) / n) * 100)));
}

export async function computeNumbers(client: Client, counters: CounterStore, now = new Date()): Promise<Numbers> {
  const today = localDate(client.timezone, now);
  const yesterday = shiftDate(today, -1);
  const days: Day[] = [];
  for (let i = 27; i >= 0; i--) {
    const date = shiftDate(yesterday, -i);
    days.push(toDay(date, await counters.get(client.siteId, date), client.funnel));
  }
  const todaySoFar = toDay(today, await counters.get(client.siteId, today), client.funnel);

  const w = days.slice(-7);
  const p = days.slice(-14, -7);
  const week = { visitors: sum(w.map((d) => d.visitors)), wins: sum(w.map((d) => d.wins)), rate: 0 };
  week.rate = rate(week.wins, week.visitors);
  const prevWeek = { visitors: sum(p.map((d) => d.visitors)), wins: sum(p.map((d) => d.wins)), rate: 0 };
  prevWeek.rate = rate(prevWeek.wins, prevWeek.visitors);

  // Month to date, through yesterday, in the client's calendar.
  const monthStart = `${yesterday.slice(0, 7)}-01`;
  const [y, m] = yesterday.split("-").map(Number) as [number, number];
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mtdDays: Day[] = [];
  for (let d = monthStart; d <= yesterday; d = shiftDate(d, 1)) {
    mtdDays.push(days.find((x) => x.date === d) ?? toDay(d, await counters.get(client.siteId, d), client.funnel));
  }
  const monthToDate = { wins: sum(mtdDays.map((d) => d.wins)), daysElapsed: mtdDays.length, daysInMonth };

  const nowEntered = funnelOver(w, client.funnel);
  const prevEntered = funnelOver(p, client.funnel);
  const nowDrops = drops(nowEntered);
  const prevDrops = drops(prevEntered);
  const funnel: FunnelStep[] =
    client.funnel.length > 1
      ? client.funnel.slice(0, -1).map((page, i) => ({
          page,
          entered: nowEntered[i] ?? 0,
          dropPct: nowDrops[i] ?? 0,
          prevDropPct: (prevEntered[i] ?? 0) > 0 ? (prevDrops[i] ?? 0) : null,
        }))
      : [];

  const allPages = new Set([...w, ...p].flatMap((d) => Object.keys(d.pages)));
  const movers = [...allPages]
    .map((page) => {
      const sessions = sum(w.map((d) => d.pages[page]?.sessions ?? 0));
      const prev = sum(p.map((d) => d.pages[page]?.sessions ?? 0));
      return { page, sessions, prev, changePct: pctChange(sessions, prev) ?? (sessions > 0 ? 100 : 0) };
    })
    // Ignore tiny pages: +300% on 4 visits is noise.
    .filter((x) => Math.max(x.sessions, x.prev) >= 20)
    .sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct))
    .slice(0, 5);

  const tally = (ds: Day[]) => {
    const t: Record<string, number> = {};
    for (const d of ds) for (const [k, n] of Object.entries(d.sources)) t[k] = (t[k] ?? 0) + n;
    return t;
  };
  const nowSrc = tally(w);
  const prevSrc = tally(p);
  const sources = [...new Set([...Object.keys(nowSrc), ...Object.keys(prevSrc)])]
    .map((name) => ({ name, visits: nowSrc[name] ?? 0, prev: prevSrc[name] ?? 0, changePct: pctChange(nowSrc[name] ?? 0, prevSrc[name] ?? 0) }))
    .sort((a, b) => b.visits - a.visits || b.prev - a.prev);

  return {
    today,
    yesterday,
    sources,
    days,
    todaySoFar,
    week,
    prevWeek,
    monthToDate,
    funnel,
    movers,
    hasData: days.some((d) => d.visitors > 0) || todaySoFar.visitors > 0,
  };
}
