// Who our clients are, how to reach them, and what they are allowed to do.
//
// Kept in the same SQLite file as the counters (SQLITE_PATH) so there is still
// one thing to back up. The Google refresh token is stored encrypted — see
// lib/secret.ts.
import { DatabaseSync } from "node:sqlite";
import { randomBytes, randomUUID } from "node:crypto";

export type Plan = "basic" | "plus";

export interface Client {
  id: string;
  name: string;
  /** E.164, e.g. +18015551234 — the number they text us from. */
  phone: string;
  plan: Plan;
  /** Questions per day on the texting add-on. Only meaningful on "plus". */
  textQaDailyCap: number;
  /** GA4 property resource name, e.g. "properties/123456789". */
  gaProperty: string | null;
  /** Encrypted Google refresh token, or null when not connected. */
  googleTokenEnc: string | null;
  /** IANA zone, so "yesterday" means the client's yesterday. */
  timezone: string;
  /** Public id in the tracking snippet (data-site). Not a secret, not the client id. */
  siteId: string;
  /** Page paths in funnel order, e.g. ["/", "/pricing", "/checkout", "/thank-you"]. */
  funnel: string[];
  /** Answers to the focus questionnaire, or null until they've answered. */
  profile: FocusProfile | null;
  billing: Billing;
  /** They unsubscribed from summary emails. Texts are managed separately (STOP). */
  emailOptOut: boolean;
}

export type BillingStatus = "none" | "active" | "past_due" | "canceled";

export interface Billing {
  status: BillingStatus;
  /** Signed up at founding member prices (kept for as long as they stay subscribed). */
  founding: boolean;
  stripeCustomer: string | null;
  stripeSubscription: string | null;
}

export type BusinessType = "online_store" | "bookings" | "leads" | "local";
export type Goal = "more_sales" | "convert_better" | "more_visitors" | "fix_leaks";

export interface FocusProfile {
  businessType: BusinessType;
  goal: Goal;
  /** What a "win" is called for them: order, booking, lead, call… */
  winWord: string;
  /** Wins per month that would make it a good month; optional. */
  monthlyTarget: number | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS clients (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  phone              TEXT NOT NULL UNIQUE,
  plan               TEXT NOT NULL DEFAULT 'basic',
  text_qa_daily_cap  INTEGER NOT NULL DEFAULT 10,
  ga_property        TEXT,
  google_token_enc   TEXT,
  timezone           TEXT NOT NULL DEFAULT 'America/Denver',
  created_at         TEXT NOT NULL
);

-- One row per client per day: how many texted questions we have answered.
CREATE TABLE IF NOT EXISTS text_qa_usage (
  client_id TEXT    NOT NULL,
  date      TEXT    NOT NULL,
  count     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (client_id, date)
);
`;

interface Row {
  id: string;
  name: string;
  phone: string;
  plan: string;
  text_qa_daily_cap: number;
  ga_property: string | null;
  google_token_enc: string | null;
  timezone: string;
  site_id: string;
  funnel: string | null;
  profile: string | null;
  billing_status: string | null;
  stripe_customer: string | null;
  stripe_subscription: string | null;
  founding: number | null;
  email_opt_out: number | null;
}

function parseProfile(raw: string | null): FocusProfile | null {
  try {
    const v = JSON.parse(raw ?? "null");
    return v && typeof v.goal === "string" && typeof v.businessType === "string" ? (v as FocusProfile) : null;
  } catch {
    return null;
  }
}

function parseFunnel(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "");
    if (Array.isArray(v) && v.every((x) => typeof x === "string") && v.length > 0) return v;
  } catch {}
  return ["/"];
}

const newSiteId = (): string => randomBytes(9).toString("base64url");

const toClient = (r: Row): Client => ({
  id: r.id,
  name: r.name,
  phone: r.phone,
  plan: r.plan === "plus" ? "plus" : "basic",
  textQaDailyCap: r.text_qa_daily_cap,
  gaProperty: r.ga_property,
  googleTokenEnc: r.google_token_enc,
  timezone: r.timezone,
  siteId: r.site_id,
  funnel: parseFunnel(r.funnel),
  profile: parseProfile(r.profile),
  billing: {
    status: (["active", "past_due", "canceled"] as const).find((x) => x === r.billing_status) ?? "none",
    founding: r.founding === 1,
    stripeCustomer: r.stripe_customer,
    stripeSubscription: r.stripe_subscription,
  },
  emailOptOut: r.email_opt_out === 1,
});

export const E164 = /^\+[1-9]\d{7,14}$/;

export class ClientStore {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
    this.migrate();
  }

  /** Columns added after the first release. Safe to run on every start. */
  private migrate(): void {
    const cols = new Set((this.db.prepare(`PRAGMA table_info(clients)`).all() as { name: string }[]).map((c) => c.name));
    if (!cols.has("site_id")) this.db.exec(`ALTER TABLE clients ADD COLUMN site_id TEXT`);
    if (!cols.has("funnel")) this.db.exec(`ALTER TABLE clients ADD COLUMN funnel TEXT`);
    if (!cols.has("profile")) this.db.exec(`ALTER TABLE clients ADD COLUMN profile TEXT`);
    for (const c of ["billing_status", "stripe_customer", "stripe_subscription"]) {
      if (!cols.has(c)) this.db.exec(`ALTER TABLE clients ADD COLUMN ${c} TEXT`);
    }
    if (!cols.has("founding")) this.db.exec(`ALTER TABLE clients ADD COLUMN founding INTEGER`);
    if (!cols.has("email_opt_out")) this.db.exec(`ALTER TABLE clients ADD COLUMN email_opt_out INTEGER`);
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_site ON clients(site_id)`);
    const missing = this.db.prepare(`SELECT id FROM clients WHERE site_id IS NULL`).all() as { id: string }[];
    for (const { id } of missing) this.db.prepare(`UPDATE clients SET site_id = ? WHERE id = ?`).run(newSiteId(), id);
  }

  add(input: { name: string; phone: string; plan?: Plan; textQaDailyCap?: number; timezone?: string }): Client {
    if (!E164.test(input.phone)) throw new Error(`phone must be E.164, like +18015551234 (got ${input.phone})`);
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO clients (id, name, phone, plan, text_qa_daily_cap, timezone, created_at, site_id, funnel)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.phone,
        input.plan ?? "basic",
        input.textQaDailyCap ?? 10,
        input.timezone ?? "America/Denver",
        new Date().toISOString(),
        newSiteId(),
        JSON.stringify(["/"]),
      );
    return this.byId(id)!;
  }

  byId(id: string): Client | null {
    const r = this.db.prepare(`SELECT * FROM clients WHERE id = ?`).get(id) as Row | undefined;
    return r ? toClient(r) : null;
  }

  byPhone(phone: string): Client | null {
    const r = this.db.prepare(`SELECT * FROM clients WHERE phone = ?`).get(phone) as Row | undefined;
    return r ? toClient(r) : null;
  }

  bySiteId(siteId: string): Client | null {
    const r = this.db.prepare(`SELECT * FROM clients WHERE site_id = ?`).get(siteId) as Row | undefined;
    return r ? toClient(r) : null;
  }

  setFunnel(id: string, paths: string[]): void {
    this.db.prepare(`UPDATE clients SET funnel = ? WHERE id = ?`).run(JSON.stringify(paths), id);
  }

  setProfile(id: string, profile: FocusProfile): void {
    this.db.prepare(`UPDATE clients SET profile = ? WHERE id = ?`).run(JSON.stringify(profile), id);
  }

  setBilling(id: string, b: Partial<Billing> & { plan?: Plan }): void {
    const cur = this.byId(id);
    if (!cur) return;
    this.db
      .prepare(`UPDATE clients SET billing_status = ?, stripe_customer = ?, stripe_subscription = ?, plan = ?, founding = ? WHERE id = ?`)
      .run(
        b.status ?? cur.billing.status,
        b.stripeCustomer !== undefined ? b.stripeCustomer : cur.billing.stripeCustomer,
        b.stripeSubscription !== undefined ? b.stripeSubscription : cur.billing.stripeSubscription,
        b.plan ?? cur.plan,
        (b.founding ?? cur.billing.founding) ? 1 : 0,
        id,
      );
  }

  setEmailOptOut(id: string, optOut: boolean): void {
    this.db.prepare(`UPDATE clients SET email_opt_out = ? WHERE id = ?`).run(optOut ? 1 : 0, id);
  }

  /** Founding spots taken (ever), so the offer closes at the cap. */
  foundingCount(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM clients WHERE founding = 1`).get() as { n: number }).n;
  }

  byStripeCustomer(customer: string): Client | null {
    const r = this.db.prepare(`SELECT * FROM clients WHERE stripe_customer = ?`).get(customer) as Row | undefined;
    return r ? toClient(r) : null;
  }

  list(): Client[] {
    return (this.db.prepare(`SELECT * FROM clients ORDER BY name`).all() as unknown as Row[]).map(toClient);
  }

  setPlan(id: string, plan: Plan, cap?: number): void {
    this.db
      .prepare(`UPDATE clients SET plan = ?, text_qa_daily_cap = COALESCE(?, text_qa_daily_cap) WHERE id = ?`)
      .run(plan, cap ?? null, id);
  }

  setGoogleToken(id: string, tokenEnc: string | null): void {
    this.db.prepare(`UPDATE clients SET google_token_enc = ? WHERE id = ?`).run(tokenEnc, id);
  }

  setGaProperty(id: string, property: string | null): void {
    this.db.prepare(`UPDATE clients SET ga_property = ? WHERE id = ?`).run(property, id);
  }

  /**
   * Spend one question from today's allowance. Atomic: two texts arriving at
   * once cannot both squeeze past the cap. Returns false when the cap is hit.
   */
  takeTextQuestion(clientId: string, date: string, cap: number): boolean {
    if (cap <= 0) return false;
    this.db
      .prepare(`INSERT INTO text_qa_usage (client_id, date, count) VALUES (?, ?, 0) ON CONFLICT DO NOTHING`)
      .run(clientId, date);
    const res = this.db
      .prepare(`UPDATE text_qa_usage SET count = count + 1 WHERE client_id = ? AND date = ? AND count < ?`)
      .run(clientId, date, cap);
    return Number(res.changes) === 1;
  }

  /** Hand a question back, e.g. when we failed to answer it. */
  refundTextQuestion(clientId: string, date: string): void {
    this.db
      .prepare(`UPDATE text_qa_usage SET count = MAX(count - 1, 0) WHERE client_id = ? AND date = ?`)
      .run(clientId, date);
  }

  usedToday(clientId: string, date: string): number {
    const r = this.db
      .prepare(`SELECT count FROM text_qa_usage WHERE client_id = ? AND date = ?`)
      .get(clientId, date) as { count: number } | undefined;
    return r?.count ?? 0;
  }

  close(): void {
    this.db.close();
  }
}

/** Today's date in the client's own timezone, as YYYY-MM-DD. */
export function localDate(timezone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
