// Stripe over raw REST: Checkout for subscribing, the Billing Portal for
// changing plan, card or cancelling, and a signed webhook so HuMun's records
// follow what actually happened in Stripe. HuMun never sees a card number.
//
// Settings (.env): STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
// STRIPE_PRICE_BASIC, STRIPE_PRICE_PLUS (price ids from the Stripe dashboard —
// prices live in Stripe, not in this code). Use test-mode keys (sk_test_…)
// until launch.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Plan } from "../clients/client_store";
import { envNameFor, lookupPrice, priceId, type Interval } from "./plans";

const API = "https://api.stripe.com/v1";

export type Fetch = typeof fetch;

function key(): string {
  const k = process.env.STRIPE_SECRET_KEY?.trim();
  if (!k) throw new Error("STRIPE_SECRET_KEY is not set in .env");
  return k;
}

export function priceFor(plan: Plan, interval: Interval = "month", founding = false): string {
  const id = priceId(plan, interval, founding);
  if (!id) throw new Error(`${envNameFor(plan, interval, founding)} is not set in .env`);
  return id;
}

/** Kept for callers that only need the plan. */
export function planForPrice(id: string | undefined): Plan | null {
  return lookupPrice(id)?.plan ?? null;
}

async function post<T>(path: string, form: Record<string, string>, f: Fetch): Promise<T> {
  const res = await f(`${API}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key()}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new Error(`Stripe: ${body.error?.message ?? res.status}`);
  return body;
}

export async function createCheckout(
  input: { clientId: string; plan: Plan; interval?: Interval; founding?: boolean; email: string; customer: string | null; baseUrl: string },
  f: Fetch = fetch,
): Promise<string> {
  const form: Record<string, string> = {
    mode: "subscription",
    "line_items[0][price]": priceFor(input.plan, input.interval ?? "month", input.founding ?? false),
    "line_items[0][quantity]": "1",
    client_reference_id: input.clientId,
    "metadata[client_id]": input.clientId,
    "subscription_data[metadata][client_id]": input.clientId,
    success_url: `${input.baseUrl}/account?billing=success`,
    cancel_url: `${input.baseUrl}/account?billing=cancelled`,
    allow_promotion_codes: "true",
  };
  if (input.customer) form.customer = input.customer;
  else form.customer_email = input.email;
  const s = await post<{ url?: string }>("/checkout/sessions", form, f);
  if (!s.url) throw new Error("Stripe returned no checkout link");
  return s.url;
}

export async function createPortal(input: { customer: string; baseUrl: string }, f: Fetch = fetch): Promise<string> {
  const s = await post<{ url?: string }>("/billing_portal/sessions", { customer: input.customer, return_url: `${input.baseUrl}/account` }, f);
  if (!s.url) throw new Error("Stripe returned no billing portal link");
  return s.url;
}

/**
 * Stripe-Signature: t=<unix>,v1=<hex hmac-sha256 of "t.payload">. Rejects
 * forgeries and anything older than five minutes (replays).
 */
export function verifyStripe(payload: string, header: string | null, secret: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=") as [string, string]));
  const t = Number(parts.t);
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!Number.isFinite(t) || Math.abs(nowSec - t) > 300 || sigs.length === 0) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex"));
  return sigs.some((s) => {
    const got = Buffer.from(s);
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

export function signStripe(payload: string, secret: string, t = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;
}
