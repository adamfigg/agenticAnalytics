// The three pages a client sees when connecting Google Analytics:
//
//   GET /connect/google?t=TOKEN          -> sends them to Google's consent screen
//   GET /oauth/google/callback           -> Google sends them back here
//   GET /connect/google/property?t=&p=   -> they pick a property (only if they have several)
//
// TOKEN is a signed, expiring client id (lib/secret.ts), so a connect link
// can't be edited to attach a Google account to someone else's record.
import type { ClientStore } from "../clients/client_store";
import { decrypt, encrypt, signToken, verifyToken } from "../lib/secret";
import { accessToken, authUrl, exchangeCode, listProperties } from "./google";
import { esc, page } from "../server/html";
import type { Alerts } from "../ops/alerts";
import { errText } from "../ops/log";

const done = (name: string, prop: string) =>
  page(
    "Connected",
    `<h1>You're connected.</h1><p>HuMun can now read <strong>${esc(prop)}</strong> for ${esc(name)}. Text your questions to your HuMun number any time.</p>
<small>HuMun has read-only access to your Analytics reports and nothing else in your Google account. You can remove it any time at myaccount.google.com/permissions.</small>`,
  );

export function createConnectHandlers(clients: ClientStore, alerts?: Alerts) {
  return {
    async start(req: Request): Promise<Response> {
      const t = new URL(req.url).searchParams.get("t");
      const id = verifyToken(t);
      const client = id ? clients.byId(id) : null;
      if (!client) return page("Link expired", "<h1>This link has expired.</h1><p>Ask us for a fresh connect link.</p>", 400);
      return new Response(null, { status: 302, headers: { location: authUrl(signToken(client.id, 15 * 60)) } });
    },

    async callback(req: Request): Promise<Response> {
      const q = new URL(req.url).searchParams;
      if (q.get("error")) {
        return page("Not connected", "<h1>Nothing was connected.</h1><p>You can use your connect link again whenever you're ready.</p>");
      }
      const id = verifyToken(q.get("state"));
      const client = id ? clients.byId(id) : null;
      const code = q.get("code");
      if (!client || !code) return page("Link expired", "<h1>That sign-in expired.</h1><p>Open your connect link again.</p>", 400);

      try {
        const { refreshToken, accessToken: token } = await exchangeCode(code);
        clients.setGoogleToken(client.id, encrypt(refreshToken));
        const props = await listProperties(token);

        if (props.length === 0) {
          clients.setGaProperty(client.id, null);
          return page("No Analytics found", "<h1>No Google Analytics 4 properties on that account.</h1><p>Sign in with the Google account that owns your Analytics, using your connect link again.</p>");
        }
        if (props.length === 1) {
          clients.setGaProperty(client.id, props[0]!.property);
          return done(client.name, props[0]!.name);
        }
        const t = signToken(client.id, 60 * 60);
        const links = props
          .map((p) => `<a class="b" href="/connect/google/property?t=${encodeURIComponent(t)}&p=${encodeURIComponent(p.property)}">${esc(p.name)}<br><small>${esc(p.account)}</small></a>`)
          .join("");
        return page("Pick your site", `<h1>Which site should HuMun watch?</h1>${links}`);
      } catch (err) {
        await alerts?.raise({
          key: `connect:${client.id}`,
          severity: "warning",
          title: `${client.name} couldn't connect Google Analytics`,
          detail: errText(err),
          clientId: client.id,
        });
        return page("Couldn't connect", `<h1>That didn't work.</h1><p>${esc(err instanceof Error ? err.message : "Unknown error")}</p>`, 502);
      }
    },

    async chooseProperty(req: Request): Promise<Response> {
      const q = new URL(req.url).searchParams;
      const id = verifyToken(q.get("t"));
      const client = id ? clients.byId(id) : null;
      const property = q.get("p") ?? "";
      if (!client || !client.googleTokenEnc || !/^properties\/\d+$/.test(property)) {
        return page("Link expired", "<h1>That link expired.</h1><p>Open your connect link again.</p>", 400);
      }
      // Only accept a property this Google sign-in can actually read.
      const props = await listProperties(await accessToken(decrypt(client.googleTokenEnc)));
      const match = props.find((p) => p.property === property);
      if (!match) return page("Not allowed", "<h1>That property isn't on your account.</h1>", 403);
      clients.setGaProperty(client.id, property);
      return done(client.name, match.name);
    },
  };
}
