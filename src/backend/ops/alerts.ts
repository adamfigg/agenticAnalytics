// Tell the HuMun team the moment something breaks — before a client notices.
//
// Every alert is recorded (so /admin shows the history) and sent to the team
// by email and/or text. The same problem is sent at most once an hour, so a
// broken provider can't flood your phone; repeats are counted instead.
//
// Settings (.env):
//   ALERT_EMAIL   where alert emails go (needs RESEND_API_KEY)
//   ALERT_PHONE   where alert texts go, E.164 (needs Twilio settings)
import { DatabaseSync } from "node:sqlite";
import { log } from "./log";
import { sendText } from "../textqa/twilio";

export type Severity = "warning" | "critical";

export interface Alert {
  id: number;
  key: string;
  severity: Severity;
  title: string;
  detail: string;
  clientId: string | null;
  count: number;
  firstAt: string;
  lastAt: string;
  sentAt: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS alerts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  key        TEXT NOT NULL,
  severity   TEXT NOT NULL,
  title      TEXT NOT NULL,
  detail     TEXT NOT NULL,
  client_id  TEXT,
  count      INTEGER NOT NULL DEFAULT 1,
  first_at   TEXT NOT NULL,
  last_at    TEXT NOT NULL,
  sent_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_key ON alerts(key, last_at);
`;

export const THROTTLE_MS = 60 * 60 * 1000;

export interface Notifier {
  email(subject: string, text: string): Promise<boolean>;
  sms(text: string): Promise<boolean>;
}

/** Real channels: Resend for email, Twilio for texts. Missing settings = that channel is skipped. */
export const liveNotifier: Notifier = {
  async email(subject, text) {
    const key = process.env.RESEND_API_KEY?.trim();
    const to = process.env.ALERT_EMAIL?.trim();
    if (!key || !to) return false;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.RESEND_FROM?.trim() || "onboarding@resend.dev", to: [to], subject, text }),
    }).catch(() => null);
    return !!res?.ok;
  },
  async sms(text) {
    const to = process.env.ALERT_PHONE?.trim();
    if (!to) return false;
    return (await sendText(to, text)).ok;
  },
};

interface Row {
  id: number;
  key: string;
  severity: string;
  title: string;
  detail: string;
  client_id: string | null;
  count: number;
  first_at: string;
  last_at: string;
  sent_at: string | null;
}

const toAlert = (r: Row): Alert => ({
  id: r.id,
  key: r.key,
  severity: r.severity === "critical" ? "critical" : "warning",
  title: r.title,
  detail: r.detail,
  clientId: r.client_id,
  count: r.count,
  firstAt: r.first_at,
  lastAt: r.last_at,
  sentAt: r.sent_at,
});

export class Alerts {
  private db: DatabaseSync;

  constructor(path: string, private notifier: Notifier = liveNotifier, private now: () => number = Date.now) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  /**
   * Raise an alert. `key` identifies the problem ("sms-send:<client>") so repeats
   * fold into one row. Never throws: an alerting failure must not take down the
   * request that hit the original problem.
   */
  async raise(input: { key: string; severity: Severity; title: string; detail: string; clientId?: string | null }): Promise<void> {
    try {
      const nowIso = new Date(this.now()).toISOString();
      const since = new Date(this.now() - THROTTLE_MS).toISOString();
      log(input.severity === "critical" ? "error" : "warn", "alert", { key: input.key, title: input.title, detail: input.detail });

      const recent = this.db
        .prepare(`SELECT * FROM alerts WHERE key = ? AND last_at >= ? ORDER BY id DESC LIMIT 1`)
        .get(input.key, since) as Row | undefined;
      if (recent) {
        this.db.prepare(`UPDATE alerts SET count = count + 1, last_at = ?, detail = ? WHERE id = ?`).run(nowIso, input.detail, recent.id);
        return; // already told you within the hour
      }

      const res = this.db
        .prepare(`INSERT INTO alerts (key, severity, title, detail, client_id, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(input.key, input.severity, input.title, input.detail, input.clientId ?? null, nowIso, nowIso);

      const subject = `[HuMun ${input.severity}] ${input.title}`;
      const [mailed, texted] = await Promise.all([
        this.notifier.email(subject, `${input.title}\n\n${input.detail}\n\nAll alerts: /admin`).catch(() => false),
        input.severity === "critical" ? this.notifier.sms(`HuMun: ${input.title}`.slice(0, 160)).catch(() => false) : Promise.resolve(false),
      ]);
      if (mailed || texted) this.db.prepare(`UPDATE alerts SET sent_at = ? WHERE id = ?`).run(nowIso, Number(res.lastInsertRowid));
      else log("warn", "alert_not_delivered", { key: input.key, hint: "set ALERT_EMAIL (with RESEND_API_KEY) or ALERT_PHONE in .env" });
    } catch (err) {
      log("error", "alert_failed", { key: input.key, error: err instanceof Error ? err.message : String(err) });
    }
  }

  recent(limit = 50): Alert[] {
    return (this.db.prepare(`SELECT * FROM alerts ORDER BY last_at DESC LIMIT ?`).all(limit) as unknown as Row[]).map(toAlert);
  }

  close(): void {
    this.db.close();
  }
}
