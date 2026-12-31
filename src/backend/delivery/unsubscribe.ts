// Unsubscribe from summary emails.
//
//   GET  /unsubscribe?c=TOKEN   a confirm page (a click, not a visit, unsubscribes:
//                               email security scanners open links automatically)
//   POST /unsubscribe?c=TOKEN   unsubscribes — from our page's button, or the
//                               one-click "Unsubscribe" mail apps show (RFC 8058)
//
// TOKEN is a permanent signed link (lib/secret.ts), so an old email's link
// still works and can't be edited to unsubscribe someone else.
import type { ClientStore } from "../clients/client_store";
import { signLink, verifyLink } from "../lib/secret";
import { BRAND } from "../lib/brand";
import { esc, page } from "../server/html";
import { log } from "../ops/log";

const PURPOSE = "unsubscribe";

export function unsubscribeUrl(baseUrl: string, clientId: string): string {
  return `${baseUrl.replace(/\/$/, "")}/unsubscribe?c=${encodeURIComponent(signLink(PURPOSE, clientId))}`;
}

export function createUnsubscribeHandler(clients: ClientStore) {
  return async function unsubscribe(req: Request): Promise<Response> {
    const token = new URL(req.url).searchParams.get("c");
    const id = verifyLink(PURPOSE, token);
    const client = id ? clients.byId(id) : null;
    if (!client) return page("Link not valid", "<h1>That unsubscribe link isn't valid.</h1><p>Reply to any HuMun email and we'll take you off the list by hand.</p>", 400);

    if (req.method === "POST") {
      clients.setEmailOptOut(client.id, true);
      log("info", "email_unsubscribed", { client: client.id });
      return page(
        "Unsubscribed",
        `<h1>You're unsubscribed.</h1><p>${esc(client.name)} won't get summary emails from ${BRAND.name} anymore. Your dashboard still works, and you can turn emails back on from your account page.</p>`,
      );
    }
    return page(
      "Unsubscribe",
      `<h1>Stop summary emails?</h1><p>${esc(client.name)} will stop getting ${BRAND.name}'s morning summaries by email. Texts and your dashboard aren't affected.</p>
<form method="post" action="/unsubscribe?c=${encodeURIComponent(token!)}"><button class="b p" type="submit">Unsubscribe</button></form>`,
    );
  };
}
