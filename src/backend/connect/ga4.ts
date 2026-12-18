// Reading a client's GA4 reports through the Data API.
//
// The model never writes a raw API request. It asks for a report through a
// small, fixed vocabulary (below), and this file turns that into the real call.
// That keeps answers grounded in numbers GA actually returned, keeps the
// request cheap, and means a confused or manipulated question can only ever
// produce a read-only report about the client's own site.
const DATA_URL = "https://analyticsdata.googleapis.com/v1beta";

export const METRICS = [
  "activeUsers",
  "newUsers",
  "sessions",
  "screenPageViews",
  "engagementRate",
  "averageSessionDuration",
  "bounceRate",
  "keyEvents",
  "ecommercePurchases",
  "totalRevenue",
  "addToCarts",
  "checkouts",
] as const;

export const DIMENSIONS = [
  "date",
  "pagePath",
  "landingPage",
  "sessionDefaultChannelGroup",
  "sessionSource",
  "sessionMedium",
  "sessionCampaignName",
  "deviceCategory",
  "country",
  "city",
  "eventName",
  "itemName",
] as const;

export type Metric = (typeof METRICS)[number];
export type Dimension = (typeof DIMENSIONS)[number];

export interface ReportRequest {
  start_date: string;
  end_date: string;
  metrics: Metric[];
  dimensions?: Dimension[];
  limit?: number;
  /** Only rows whose page path contains this text. */
  page_path_contains?: string;
}

/** GA accepts YYYY-MM-DD, "today", "yesterday" and "NdaysAgo". Nothing else gets through. */
const DATE = /^(\d{4}-\d{2}-\d{2}|today|yesterday|\d{1,3}daysAgo)$/;

export function validate(req: ReportRequest): string | null {
  if (!DATE.test(req.start_date) || !DATE.test(req.end_date)) return "dates must be YYYY-MM-DD, today, yesterday, or NdaysAgo";
  if (!Array.isArray(req.metrics) || req.metrics.length === 0) return "ask for at least one metric";
  if (req.metrics.length > 6) return "at most 6 metrics";
  for (const m of req.metrics) if (!METRICS.includes(m)) return `unknown metric ${m}`;
  if ((req.dimensions?.length ?? 0) > 2) return "at most 2 dimensions";
  for (const d of req.dimensions ?? []) if (!DIMENSIONS.includes(d)) return `unknown dimension ${d}`;
  if (req.page_path_contains !== undefined && (typeof req.page_path_contains !== "string" || req.page_path_contains.length > 200)) {
    return "page_path_contains must be a short string";
  }
  return null;
}

export interface ReportResult {
  columns: string[];
  rows: (string | number)[][];
  /** Totals across all rows, when GA provides them. */
  totals?: Record<string, number>;
  rowCount: number;
}

export async function runReport(token: string, property: string, req: ReportRequest): Promise<ReportResult> {
  const problem = validate(req);
  if (problem) throw new Error(problem);

  const dims = req.dimensions ?? [];
  const body: Record<string, unknown> = {
    dateRanges: [{ startDate: req.start_date, endDate: req.end_date }],
    metrics: req.metrics.map((name) => ({ name })),
    dimensions: dims.map((name) => ({ name })),
    limit: Math.min(Math.max(req.limit ?? 10, 1), 25),
    metricAggregations: ["TOTAL"],
  };
  if (dims.length) body.orderBys = [{ metric: { metricName: req.metrics[0] }, desc: true }];
  if (dims.includes("date")) body.orderBys = [{ dimension: { dimensionName: "date" } }];
  if (req.page_path_contains) {
    body.dimensionFilter = {
      filter: { fieldName: dims.includes("landingPage") ? "landingPage" : "pagePath", stringFilter: { matchType: "CONTAINS", value: req.page_path_contains } },
    };
    if (!dims.includes("pagePath") && !dims.includes("landingPage")) {
      // GA requires the filtered dimension to be in the request.
      body.dimensions = [...dims, "pagePath"].map((name) => ({ name }));
    }
  }

  const res = await fetch(`${DATA_URL}/${property}:runReport`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as {
    dimensionHeaders?: { name: string }[];
    metricHeaders?: { name: string }[];
    rows?: { dimensionValues?: { value: string }[]; metricValues?: { value: string }[] }[];
    totals?: { metricValues?: { value: string }[] }[];
    rowCount?: number;
    error?: { message: string };
  };
  if (!res.ok) throw new Error(`GA4 report failed: ${data.error?.message ?? res.status}`);

  const dh = (data.dimensionHeaders ?? []).map((h) => h.name);
  const mh = (data.metricHeaders ?? []).map((h) => h.name);
  const num = (v: string): number => Math.round(Number(v) * 100) / 100;

  const totals: Record<string, number> = {};
  data.totals?.[0]?.metricValues?.forEach((v, i) => (totals[mh[i]!] = num(v.value)));

  return {
    columns: [...dh, ...mh],
    rows: (data.rows ?? []).map((r) => [
      ...(r.dimensionValues ?? []).map((v) => v.value),
      ...(r.metricValues ?? []).map((v) => num(v.value)),
    ]),
    totals: Object.keys(totals).length ? totals : undefined,
    rowCount: data.rowCount ?? 0,
  };
}
