// Catches the failure nobody reports: a client's site quietly stops sending
// visits (snippet removed in a redesign, a broken deploy, a blocked script).
// Runs hourly. A site that had visits on each of the last three days and has
// none at all yesterday or so far today raises one alert per client per day.
import type { ClientStore } from "../clients/client_store";
import { localDate } from "../clients/client_store";
import type { CounterStore } from "../ingest/store";
import { shiftDate } from "../ingest/store";
import type { Alerts } from "./alerts";

export async function checkQuietSites(clients: ClientStore, counters: CounterStore, alerts: Alerts, now = new Date()): Promise<string[]> {
  const quiet: string[] = [];
  for (const c of clients.list()) {
    const today = localDate(c.timezone, now);
    const v = async (d: string) => (await counters.get(c.siteId, d))?.visitors ?? 0;
    const [t, y, d2, d3, d4] = await Promise.all([0, 1, 2, 3, 4].map((n) => v(shiftDate(today, -n))));
    const wasActive = d2! > 0 && d3! > 0 && d4! > 0;
    if (wasActive && y === 0 && t === 0) {
      quiet.push(c.id);
      await alerts.raise({
        key: `quiet-site:${c.id}:${today}`,
        severity: "warning",
        title: `${c.name}'s site stopped sending visits`,
        detail: `No visits yesterday or today after steady traffic. Check the HuMun snippet is still on their pages (site id ${c.siteId}).`,
        clientId: c.id,
      });
    }
  }
  return quiet;
}
