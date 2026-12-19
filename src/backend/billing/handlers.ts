// POST /billing/checkout   start a subscription (Basic or Plus)
// POST /billing/portal     change plan, update card, or cancel — in Stripe
// POST /billing/webhook    Stripe tells us what happened
import type { ClientStore } from "../clients/client_store";
import type { AccountStore } from "../auth/account_store";
import { readCookie } from "../auth/handlers";
import { redirect } from "../server/html";
import type { Alerts } from "../ops/alerts";
import { errText, log } from "../ops/log";
import { createCheckout, createPortal, verifyStripe, type Fetch } from "./stripe";
import { foundingOpen, lookupPrice } from "./plans";

interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, any> };
}

export function createBillingHandlers(deps: {
  clients: ClientStore;
  accounts: AccountStore;
  publicBaseUrl: string;
  alerts?: Alerts;
  fetch?: Fetch;
}) {
  const base = deps.publicBaseUrl.replace(/\/$/, "");
  const f = deps.fetch ?? fetch;
  const sameOrigin = (req: Request) => req.headers.get("origin") === new URL(base).origin;
  const signedIn = (req: Request) => {
    const user = deps.accounts.sessionUser(readCookie(req, "hm_session"));
    const client = user?.clientId ? deps.clients.byId(user.clientId) : null;
    return user && client ? { user, client } : null;
  };

  return {
    async checkout(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const who = signedIn(req);
      if (!who) return redirect("/login");
      const form = new URLSearchParams(await req.text());
      const plan = form.get("plan") === "plus" ? "plus" : "basic";
      const interval = form.get("interval") === "year" ? "year" : "month";
      // Founding is decided here, never trusted from the form.
      const founding = who.client.billing.founding || foundingOpen(deps.clients.foundingCount());
      try {
        const url = await createCheckout(
          { clientId: who.client.id, plan, interval, founding, email: who.user.email, customer: who.client.billing.stripeCustomer, baseUrl: base },
          f,
        );
        return new Response(null, { status: 303, headers: { location: url } });
      } catch (err) {
        await deps.alerts?.raise({ key: "billing:checkout", severity: "critical", title: "A client couldn't start checkout", detail: errText(err), clientId: who.client.id });
        return redirect("/account?billing=error");
      }
    },

    async portal(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const who = signedIn(req);
      if (!who) return redirect("/login");
      if (!who.client.billing.stripeCustomer) return redirect("/account");
      try {
        return new Response(null, { status: 303, headers: { location: await createPortal({ customer: who.client.billing.stripeCustomer, baseUrl: base }, f) } });
      } catch (err) {
        await deps.alerts?.raise({ key: "billing:portal", severity: "warning", title: "A client couldn't open billing settings", detail: errText(err), clientId: who.client.id });
        return redirect("/account?billing=error");
      }
    },

    async webhook(req: Request): Promise<Response> {
      const payload = await req.text();
      if (!verifyStripe(payload, req.headers.get("stripe-signature"), process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "")) {
        log("warn", "stripe_bad_signature", {});
        return new Response("bad signature", { status: 400 });
      }
      const event = JSON.parse(payload) as StripeEvent;
      const o = event.data.object;

      if (event.type === "checkout.session.completed") {
        const clientId = o.client_reference_id ?? o.metadata?.client_id;
        if (clientId && deps.clients.byId(clientId)) {
          deps.clients.setBilling(clientId, { stripeCustomer: o.customer ?? null, stripeSubscription: o.subscription ?? null, status: "active" });
          log("info", "billing_checkout_completed", { client: clientId });
        }
      } else if (event.type === "customer.subscription.created" || event.type === "customer.subscription.updated") {
        const client = deps.clients.byStripeCustomer(o.customer) ?? (o.metadata?.client_id ? deps.clients.byId(o.metadata.client_id) : null);
        if (client) {
          const price = lookupPrice(o.items?.data?.[0]?.price?.id);
          const plan = price?.plan ?? client.plan;
          const status = o.status === "active" || o.status === "trialing" ? "active" : o.status === "past_due" || o.status === "unpaid" ? "past_due" : "canceled";
          deps.clients.setBilling(client.id, { stripeCustomer: o.customer, stripeSubscription: o.id, status, plan, founding: client.billing.founding || !!price?.founding });
          log("info", "billing_subscription", { client: client.id, plan, status });
        }
      } else if (event.type === "customer.subscription.deleted") {
        const client = deps.clients.byStripeCustomer(o.customer);
        if (client) {
          // Texting stops with the subscription: back to Basic, marked cancelled.
          deps.clients.setBilling(client.id, { status: "canceled", stripeSubscription: null, plan: "basic" });
          await deps.alerts?.raise({ key: `billing:cancel:${client.id}`, severity: "warning", title: `${client.name} cancelled their subscription`, detail: "Their plan is back to Basic.", clientId: client.id });
        }
      } else if (event.type === "invoice.payment_failed") {
        const client = deps.clients.byStripeCustomer(o.customer);
        if (client) {
          deps.clients.setBilling(client.id, { status: "past_due" });
          await deps.alerts?.raise({ key: `billing:failed:${client.id}`, severity: "warning", title: `${client.name}'s payment failed`, detail: "Stripe will retry and email them. Their account stays on until Stripe gives up.", clientId: client.id });
        }
      }
      return new Response("ok");
    },
  };
}
