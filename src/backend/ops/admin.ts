// GET /admin — for the HuMun team only (ADMIN_EMAILS in .env, comma-separated
// Google account emails). Recent alerts, and every client's health at a glance.
import type { ClientStore } from "../clients/client_store";
import { localDate } from "../clients/client_store";
import type { CounterStore } from "../ingest/store";
import { shiftDate } from "../ingest/store";
import type { AccountStore } from "../auth/account_store";
import { readCookie } from "../auth/handlers";
import { esc, page, redirect } from "../server/html";
import type { Alerts } from "./alerts";
import { mask } from "./log";

export function isAdmin(email: string | null | undefined): boolean {
  if (!email) return false;
  const list = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list.includes(email.toLowerCase());
}

export function createAdminHandler(deps: { clients: ClientStore; accounts: AccountStore; counters: CounterStore; alerts: Alerts }) {
  return async function admin(req: Request): Promise<Response> {
    const user = deps.accounts.sessionUser(readCookie(req, "hm_session"));
    if (!user) return redirect("/login");
    if (!isAdmin(user.email)) return new Response("not found", { status: 404 });

    const alerts = deps.alerts.recent(50);
    const rows: string[] = [];
    for (const c of deps.clients.list()) {
      const today = localDate(c.timezone);
      let last = "never";
      for (let i = 0; i < 14; i++) {
        const d = shiftDate(today, -i);
        if (((await deps.counters.get(c.siteId, d))?.visitors ?? 0) > 0) {
          last = i === 0 ? "today" : i === 1 ? "yesterday" : `${i} days ago`;
          break;
        }
      }
      rows.push(
        `<tr><td>${esc(c.name)}</td><td>${c.plan}</td><td>${esc(mask(c.phone))}</td><td>${c.gaProperty ? "connected" : `<span class="bad">not connected</span>`}</td><td>${c.profile ? "set" : `<span class="muted">not set</span>`}</td><td>${last === "never" ? `<span class="muted">never</span>` : last}</td></tr>`,
      );
    }

    const alertRows = alerts.length
      ? alerts
          .map(
            (a) =>
              `<tr><td class="${a.severity === "critical" ? "bad" : ""}">${a.severity}</td><td>${esc(a.title)}<br><small>${esc(a.detail)}</small></td><td class="n">${a.count}</td><td><small>${esc(new Date(a.lastAt).toLocaleString("en-US", { timeZone: "America/Denver" }))}</small></td><td>${a.sentAt ? "sent" : `<span class="muted">not sent</span>`}</td></tr>`,
          )
          .join("")
      : `<tr><td colspan="5" class="muted">No alerts. Everything's quiet.</td></tr>`;

    return page(
      "Admin",
      `<h1>HuMun admin</h1>
<h2>Recent alerts</h2><div class="panel" style="overflow-x:auto"><table><thead><tr><th>Level</th><th>What happened</th><th class="n">Times</th><th>Last</th><th>Told you</th></tr></thead><tbody>${alertRows}</tbody></table></div>
<h2>Clients</h2><div class="panel" style="overflow-x:auto"><table><thead><tr><th>Business</th><th>Plan</th><th>Phone</th><th>Google Analytics</th><th>Focus</th><th>Last visit</th></tr></thead><tbody>${rows.join("") || `<tr><td colspan="6" class="muted">No clients yet.</td></tr>`}</tbody></table></div>
<p><small>Times in Mountain time. Alerts go to ALERT_EMAIL and, for critical ones, ALERT_PHONE.</small></p>`,
      200,
      {},
      true,
    );
  };
}
