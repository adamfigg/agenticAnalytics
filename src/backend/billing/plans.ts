// What HuMun charges, in one place. These are the prices SHOWN to clients;
// what Stripe actually charges comes from the price ids in .env, so the two
// must match — change both together.
import type { Plan } from "../clients/client_store";

export type Interval = "month" | "year";

/** Regular prices, in dollars. Yearly = two months free. */
export const PRICES: Record<Plan, Record<Interval, number>> = {
  basic: { month: 39, year: 390 },
  plus: { month: 69, year: 690 },
};

/** Founding member prices: about 25% off, locked for as long as they stay subscribed. */
export const FOUNDING: Record<Plan, Record<Interval, number>> = {
  basic: { month: 29, year: 290 },
  plus: { month: 49, year: 490 },
};

/** How many founding spots exist (FOUNDING_SPOTS in .env overrides). */
export const foundingCap = (): number => Number(process.env.FOUNDING_SPOTS ?? 25) || 25;

const ENV: Record<string, string> = {
  "basic:month": "STRIPE_PRICE_BASIC",
  "basic:year": "STRIPE_PRICE_BASIC_YEARLY",
  "plus:month": "STRIPE_PRICE_PLUS",
  "plus:year": "STRIPE_PRICE_PLUS_YEARLY",
  "basic:month:founding": "STRIPE_PRICE_BASIC_FOUNDING",
  "basic:year:founding": "STRIPE_PRICE_BASIC_FOUNDING_YEARLY",
  "plus:month:founding": "STRIPE_PRICE_PLUS_FOUNDING",
  "plus:year:founding": "STRIPE_PRICE_PLUS_FOUNDING_YEARLY",
};

export function envNameFor(plan: Plan, interval: Interval, founding: boolean): string {
  return ENV[`${plan}:${interval}${founding ? ":founding" : ""}`]!;
}

export function priceId(plan: Plan, interval: Interval, founding: boolean): string | null {
  return process.env[envNameFor(plan, interval, founding)]?.trim() || null;
}

/** Which plan a Stripe price id belongs to, and whether it's a founding price. */
export function lookupPrice(id: string | undefined): { plan: Plan; interval: Interval; founding: boolean } | null {
  if (!id) return null;
  for (const [k, env] of Object.entries(ENV)) {
    if (process.env[env]?.trim() === id) {
      const [plan, interval, f] = k.split(":") as [Plan, Interval, string?];
      return { plan, interval, founding: f === "founding" };
    }
  }
  return null;
}

/** Founding is offered only when founding prices are set up and spots remain. */
export function foundingOpen(taken: number): boolean {
  const ready = (["basic", "plus"] as Plan[]).every((p) => priceId(p, "month", true) && priceId(p, "year", true));
  const ends = process.env.FOUNDING_ENDS?.trim(); // optional YYYY-MM-DD
  const notExpired = !ends || new Date().toISOString().slice(0, 10) <= ends;
  return ready && notExpired && taken < foundingCap();
}
