// The public ingest endpoint as clients' websites see it: answers any origin
// (the snippet runs on their domains), but only counts known site ids, so a
// stranger can't fill the database with made-up sites. Days are counted in
// each client's own time zone.
import type { ClientStore } from "../clients/client_store";
import { localDate } from "../clients/client_store";
import type { CounterStore } from "./store";
import { createIngestHandler } from "./handler";

export const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};

export function createSiteIngest(clients: ClientStore, counters: CounterStore) {
  const handler = createIngestHandler({
    store: counters,
    today: (siteId) => localDate(clients.bySiteId(siteId)?.timezone ?? "UTC"),
  });
  return async function siteIngest(req: Request): Promise<Response> {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    let siteId = "";
    try {
      siteId = String(((await req.clone().json()) as { site_id?: unknown }).site_id ?? "");
    } catch {}
    if (!clients.bySiteId(siteId)) return new Response(null, { status: 404, headers: CORS });
    const res = await handler(req);
    for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
    return res;
  };
}
