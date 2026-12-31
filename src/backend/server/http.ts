// A small Node HTTP server for the parts of HuMun that the outside world calls:
// Google's sign-in redirect and Twilio's inbound-text webhook.
//
// Every route is a Web-standard (Request) => Response handler, like the ingest
// handler, so this file is just an adapter — the same handlers mount unchanged
// on Hono, a Next route or a Worker when you pick a host.
//
//   npm run server            listens on PORT (default 8787)
//
// Google and Twilio both need a public https URL. Locally, run a tunnel
// (e.g. `ngrok http 8787`) and put its address in PUBLIC_BASE_URL.
import "../lib/env";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ClientStore } from "../clients/client_store";
import { createConnectHandlers } from "../connect/handlers";
import { createInboundSmsHandler } from "../textqa/inbound";
import { AccountStore } from "../auth/account_store";
import { createAuthHandlers } from "../auth/handlers";
import { SqliteCounterStore } from "../ingest/sqlite_store";
import { CORS, createSiteIngest } from "../ingest/site_ingest";
import { Alerts } from "../ops/alerts";
import { createAdminHandler } from "../ops/admin";
import { createBillingHandlers } from "../billing/handlers";
import { createUnsubscribeHandler } from "../delivery/unsubscribe";
import { GUIDES, renderGuide, renderGuideIndex } from "../dashboard/guides";
import { page as htmlPage } from "./html";
import { readCookie } from "../auth/handlers";
import { checkQuietSites } from "../ops/watchdog";
import { errText, log } from "../ops/log";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT ?? 8787);
const BASE = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
if (!BASE) {
  console.error("PUBLIC_BASE_URL is not set in .env — Google and Twilio need the public https address of this server.");
  process.exit(1);
}

const dbPath = process.env.SQLITE_PATH?.trim() || "./data/analytics.db";
mkdirSync(dirname(dbPath), { recursive: true });
const clients = new ClientStore(dbPath);
const accounts = new AccountStore(dbPath);
const counters = new SqliteCounterStore(dbPath);
const alerts = new Alerts(dbPath);
const auth = createAuthHandlers({ clients, accounts, counters, alerts, publicBaseUrl: BASE });
const admin = createAdminHandler({ clients, accounts, counters, alerts });
const unsubscribe = createUnsubscribeHandler(clients);
const billing = createBillingHandlers({ clients, accounts, alerts, publicBaseUrl: BASE });

// Anything that escapes a handler still reaches you.
process.on("unhandledRejection", (err) => void alerts.raise({ key: "crash:unhandled", severity: "critical", title: "Server error (unhandled)", detail: errText(err) }));
process.on("uncaughtException", (err) => void alerts.raise({ key: "crash:uncaught", severity: "critical", title: "Server error (uncaught)", detail: errText(err) }));

// Hourly: sites that quietly stopped sending visits.
setInterval(() => void checkQuietSites(clients, counters, alerts).catch((e) => log("error", "watchdog_failed", { error: errText(e) })), 60 * 60 * 1000).unref();

const TRACK_JS = readFileSync(fileURLToPath(new URL("../../../public/track.js", import.meta.url)), "utf8");
const ingest = createSiteIngest(clients, counters);
const connect = createConnectHandlers(clients, alerts);
const inbound = createInboundSmsHandler({ clients, publicBaseUrl: BASE, alerts });

type Handler = (req: Request) => Promise<Response>;
const routes: Record<string, Handler> = {
  "GET /": async () => new Response(null, { status: 302, headers: { location: "/account" } }),
  "GET /login": auth.login,
  "GET /auth/google": auth.start,
  "GET /auth/google/callback": auth.callback,
  "GET /account": auth.account,
  "POST /account/setup": auth.setup,
  "POST /account/funnel": auth.funnel,
  "POST /account/email": auth.emailToggle,
  "GET /account/focus": auth.focusForm,
  "POST /account/focus": auth.focusSave,
  "POST /logout": auth.logout,
  "GET /admin": admin,
  "GET /setup": async () => htmlPage("Install HuMun", renderGuideIndex()),
  ...Object.fromEntries(
    GUIDES.map((g) => [
      `GET /setup/${g.id}`,
      async (req: Request) => {
        const user = accounts.sessionUser(readCookie(req, "hm_session"));
        const client = user?.clientId ? clients.byId(user.clientId) : null;
        return htmlPage(`Install on ${g.name}`, renderGuide(g, BASE!, client?.siteId ?? null));
      },
    ]),
  ),
  "GET /unsubscribe": unsubscribe,
  "POST /unsubscribe": unsubscribe,
  "POST /billing/checkout": billing.checkout,
  "POST /billing/portal": billing.portal,
  "POST /billing/webhook": billing.webhook,
  "POST /api/ingest": ingest,
  "OPTIONS /api/ingest": ingest,
  "GET /track.js": async () =>
    new Response(TRACK_JS, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "public, max-age=3600", ...CORS } }),
  "GET /connect/google": connect.start,
  "GET /oauth/google/callback": connect.callback,
  "GET /connect/google/property": connect.chooseProperty,
  "POST /sms/inbound": inbound,
  "GET /health": async () => new Response("ok"),
};

async function toRequest(req: IncomingMessage): Promise<Request> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(`http://localhost${req.url ?? "/"}`, {
    method: req.method,
    headers,
    body: hasBody ? Buffer.concat(chunks) : undefined,
  });
}

async function send(res: ServerResponse, r: Response): Promise<void> {
  res.statusCode = r.status;
  r.headers.forEach((v, k) => {
    if (k !== "set-cookie") res.setHeader(k, v);
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) res.setHeader("set-cookie", cookies);
  res.end(Buffer.from(await r.arrayBuffer()));
}

createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    const handler = routes[`${req.method} ${path}`];
    if (!handler) return send(res, new Response("not found", { status: 404 }));
    await send(res, await handler(await toRequest(req)));
  } catch (err) {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    await alerts.raise({ key: `500:${req.method} ${path}`, severity: "critical", title: `Server error on ${req.method} ${path}`, detail: errText(err) });
    await send(res, new Response("server error", { status: 500 }));
  }
}).listen(PORT, () => {
  console.log(`HuMun server on http://localhost:${PORT}`);
  console.log(`  Sign in:              ${BASE}/login`);
  console.log(`  Google redirect URIs: ${BASE}/auth/google/callback  and  ${BASE}/oauth/google/callback`);
  console.log(`  Twilio SMS webhook:   ${BASE}/sms/inbound   (HTTP POST)`);
  console.log(`  Stripe webhook:       ${BASE}/billing/webhook`);
  console.log(`  Team admin:           ${BASE}/admin`);
});
