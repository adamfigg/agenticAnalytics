// From a client's questionnaire answers to what HuMun focuses on for them.
//
// The owner never picks a metric. They say what kind of business they run and
// what they want, and this file decides which numbers lead their dashboard and
// their texts (the focus, ~75% of the page) and which sit in "everything else"
// (~25%). Plain code, so the mapping is the same every time and easy to change.
import type { BusinessType, FocusProfile, Goal } from "../clients/client_store";

export type Kpi = "wins" | "conversionRate" | "visitors" | "funnel";

export interface Focus {
  /** The one number the page and texts lead with. */
  primary: Kpi;
  /** Shown beside the primary, still in the focus area. */
  supporting: Kpi[];
  /** The owner's own word for a win: "order", "booking", "lead". */
  winWord: string;
  /** Plain-English name of the goal for headings. */
  goalLabel: string;
  monthlyTarget: number | null;
}

export const BUSINESS_TYPES: [BusinessType, string, string][] = [
  ["online_store", "I sell online", "order"],
  ["bookings", "People book appointments or calls", "booking"],
  ["leads", "People fill out a form or ask for a quote", "lead"],
  ["local", "My site sends people to my shop or phone", "call or visit"],
];

export const GOALS: [Goal, string][] = [
  ["more_sales", "More customers"],
  ["convert_better", "Turn more of my visitors into customers"],
  ["more_visitors", "Get more people to my website"],
  ["fix_leaks", "Find where people give up and fix it"],
];

const MAP: Record<Goal, { primary: Kpi; supporting: Kpi[] }> = {
  more_sales: { primary: "wins", supporting: ["conversionRate", "visitors"] },
  convert_better: { primary: "conversionRate", supporting: ["funnel", "wins"] },
  more_visitors: { primary: "visitors", supporting: ["wins"] },
  fix_leaks: { primary: "funnel", supporting: ["conversionRate", "wins"] },
};

export const KPI_ORDER: Kpi[] = ["wins", "conversionRate", "visitors", "funnel"];

export function focusFor(profile: FocusProfile | null): Focus | null {
  if (!profile) return null;
  const m = MAP[profile.goal];
  if (!m) return null;
  return {
    ...m,
    winWord: profile.winWord || "sale",
    goalLabel: GOALS.find(([g]) => g === profile.goal)?.[1] ?? "Your goal",
    monthlyTarget: profile.monthlyTarget,
  };
}

/** Plain-English one-liner of the focus, for the texting agent's prompt. */
export function focusSentence(f: Focus | null): string {
  if (!f) return "The owner hasn't set a focus yet.";
  const names: Record<Kpi, string> = {
    wins: `${f.winWord}s`,
    conversionRate: `the share of visitors who become a ${f.winWord}`,
    visitors: "website visitors",
    funnel: "where people drop off before becoming a " + f.winWord,
  };
  return `The owner's main goal is "${f.goalLabel}". Lead with ${names[f.primary]}${f.monthlyTarget ? ` (target: ${f.monthlyTarget} ${f.winWord}s a month)` : ""}; then ${f.supporting.map((k) => names[k]).join(" and ")}.`;
}
