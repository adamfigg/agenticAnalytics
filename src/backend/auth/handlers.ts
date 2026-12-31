// Sign in, set up a business, see your account, sign out.
//
//   GET  /login                  sign-in page
//   GET  /auth/google            off to Google
//   GET  /auth/google/callback   back from Google: start a session
//   GET  /account                your account (or the one-time setup form)
//   POST /account/setup          create the business record
//   GET  /account/focus          the four-question focus questionnaire
//   POST /account/focus          save the answers
//   POST /account/funnel         save the funnel pages
//   POST /account/email          turn summary emails on or off
//   POST /logout                 end the session
import type { ClientStore } from "../clients/client_store";
import { E164, localDate } from "../clients/client_store";
import { signToken } from "../lib/secret";
import { esc, page, redirect } from "../server/html";
import type { AccountStore, User } from "./account_store";
import { SESSION_DAYS } from "./account_store";
import { exchangeLogin, loginUrl } from "./google_login";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { CounterStore } from "../ingest/store";
import { renderDashboard } from "../dashboard/view";
import type { Alerts } from "../ops/alerts";
import { errText } from "../ops/log";
import { BUSINESS_TYPES, GOALS } from "../dashboard/focus";
import { FOUNDING, PRICES, foundingCap, foundingOpen } from "../billing/plans";
import type { BusinessType, Client, Goal } from "../clients/client_store";

const SESSION = "hm_session";
const STATE = "hm_state";

export const TIMEZONES = [
  ["America/New_York", "Eastern"],
  ["America/Chicago", "Central"],
  ["America/Denver", "Mountain"],
  ["America/Phoenix", "Arizona"],
  ["America/Los_Angeles", "Pacific"],
  ["America/Anchorage", "Alaska"],
  ["Pacific/Honolulu", "Hawaii"],
] as const;

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

/** US numbers may be typed any common way; anything else must start with +. */
export function normalizePhone(raw: string): string | null {
  const t = raw.trim();
  const digits = t.replace(/\D/g, "");
  let out: string;
  if (t.startsWith("+")) out = `+${digits}`;
  else if (digits.length === 10) out = `+1${digits}`;
  else if (digits.length === 11 && digits.startsWith("1")) out = `+${digits}`;
  else return null;
  return E164.test(out) ? out : null;
}

/** One path per line; full URLs are reduced to their path. At most 8 steps. */
export function parseFunnelInput(raw: string): string[] {
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    let p = line.trim();
    if (!p) continue;
    try {
      if (/^https?:\/\//i.test(p)) p = new URL(p).pathname;
    } catch {
      continue;
    }
    if (!p.startsWith("/")) p = `/${p}`;
    // Keep a trailing * (prefix match for thank-you pages with order numbers); drop any other.
    const star = p.endsWith("*");
    p = p.replace(/\*/g, "").slice(0, 200) + (star ? "*" : "");
    if (!out.includes(p)) out.push(p);
    if (out.length === 8) break;
  }
  return out;
}

/** The plan box on the account page: subscribe (monthly or yearly, founding prices while open), or manage in Stripe. */
export function planPanel(client: Client, flash: string | null, foundingAvailable = false, foundingLeft = 0): string {
  const b = client.billing;
  const founding = b.founding || foundingAvailable;
  const P = founding ? FOUNDING : PRICES;
  const note =
    flash === "success"
      ? `<p class="up">You're subscribed. Thank you!</p>`
      : flash === "error"
        ? `<p class="err">We couldn't reach our payment provider. We've been alerted; please try again in a few minutes.</p>`
        : "";
  const was = (plan: "basic" | "plus") => (founding ? ` <s class="muted">$${PRICES[plan].month}</s>` : "");
  const offer =
    founding && !b.founding
      ? `<div class="panel callout" style="margin-top:0"><p class="head">Founding member pricing</p><p style="margin:0">About 25% off, locked in for as long as you stay subscribed. ${foundingLeft} of ${foundingCap()} spots left. In return we'll ask for a short feedback call each month for your first three months.</p></div>`
      : b.founding
        ? `<p class="up">You're a founding member: your price is locked in.</p>`
        : "";
  const choose = `${offer}<form method="post" action="/billing/checkout">
<fieldset><legend>Billing</legend>
<label class="opt"><input type="radio" name="interval" value="month" checked> Monthly</label>
<label class="opt"><input type="radio" name="interval" value="year"> Yearly: two months free</label></fieldset>
<button class="b" type="submit" name="plan" value="basic"><strong>Basic: $${P.basic.month}/mo${was("basic")}</strong> or $${P.basic.year}/yr<br><small>Your focused dashboard and a morning summary whenever something moves.</small></button>
<button class="b p" type="submit" name="plan" value="plus">Plus: $${P.plus.month}/mo${was("plus")} or $${P.plus.year}/yr<br><small>Everything in Basic, and text your analyst any question.</small></button>
</form><small>Secure checkout by Stripe. Cancel any time. Prices in USD.</small>`;
  const manage = `<form method="post" action="/billing/portal"><button class="b" type="submit">Change plan, switch to yearly, update card or cancel</button></form>`;
  const plan = client.plan === "plus" ? "Plus" : "Basic";
  switch (b.status) {
    case "active":
      return `${note}<p style="margin-top:0"><strong>${plan}</strong>, active.${b.founding ? " Founding member price, locked in." : ""}</p>${manage}`;
    case "past_due":
      return `${note}<p class="err" style="margin-top:0">Your last payment didn't go through. Update your card to keep ${plan} running.</p>${manage}`;
    case "canceled":
      return `${note}<p style="margin-top:0">Your subscription has ended. Pick a plan to start again.</p>${choose}`;
    default:
      return `${note}<p style="margin-top:0">Choose a plan.</p>${choose}`;
  }
}

export interface AuthDeps {
  clients: ClientStore;
  accounts: AccountStore;
  publicBaseUrl: string;
  /** Visit counters, for the dashboard. Without it the account page shows settings only. */
  counters?: CounterStore;
  alerts?: Alerts;
  /** Injected for tests. */
  exchange?: typeof exchangeLogin;
}

export function createAuthHandlers(deps: AuthDeps) {
  const base = deps.publicBaseUrl.replace(/\/$/, "");
  const secure = base.startsWith("https://") ? "; Secure" : "";
  const exchange = deps.exchange ?? exchangeLogin;
  const cookie = (name: string, value: string, maxAge: number) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;

  /** Forms only accept posts from our own pages. */
  const sameOrigin = (req: Request) => req.headers.get("origin") === new URL(base).origin;

  const current = (req: Request): User | null => deps.accounts.sessionUser(readCookie(req, SESSION));

  function setupForm(user: User, error = "", name = "", phone = ""): Response {
    const zones = TIMEZONES.map(([v, l]) => `<option value="${v}"${v === "America/Denver" ? " selected" : ""}>${l}</option>`).join("");
    return page(
      "Set up your business",
      `<h1>Welcome${user.name ? `, ${esc(user.name.split(" ")[0]!)}` : ""}.</h1><p>Two details and you're set up.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/account/setup">
<label for="name">Business name</label><input id="name" name="name" required maxlength="100" value="${esc(name)}" autocomplete="organization">
<label for="phone">Mobile number for texts</label><input id="phone" name="phone" required inputmode="tel" value="${esc(phone)}" placeholder="(801) 555-0123" autocomplete="tel">
<label for="tz">Time zone</label><select id="tz" name="tz">${zones}</select>
<button class="b p" type="submit" style="margin-top:22px">Create my account</button>
</form><small>Signed in as ${esc(user.email)}.</small>`,
      error ? 400 : 200,
    );
  }

  function focusPage(client: Client, error = ""): Response {
    const p = client.profile;
    const radio = (name: string, opts: [string, string, ...string[]][], picked?: string) =>
      opts
        .map(([v, label]) => `<label class="opt"><input type="radio" name="${name}" value="${v}"${picked === v ? " checked" : ""} required> ${esc(label)}</label>`)
        .join("");
    const winPage = client.funnel.length > 1 ? client.funnel[client.funnel.length - 1]! : "";
    return page(
      "Your focus",
      `<h1>What matters to you?</h1><p>Four quick questions. HuMun uses your answers to decide what your dashboard and texts lead with.</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/account/focus">
<fieldset><legend>1. What does your website do for your business?</legend>${radio("type", BUSINESS_TYPES, p?.businessType)}</fieldset>
<fieldset><legend>2. What do you want most right now?</legend>${radio("goal", GOALS, p?.goal)}</fieldset>
<label for="winpage">3. Which page do people see after they buy, book or send a form? <small>(optional)</small></label>
<input id="winpage" name="winpage" placeholder="/thank-you" value="${esc(winPage)}">
<label for="target">4. How many sales, bookings or leads in a month would make it a good month? <small>(optional)</small></label>
<input id="target" name="target" inputmode="numeric" placeholder="e.g. 40" value="${p?.monthlyTarget ?? ""}">
<button class="b p" type="submit" style="margin-top:22px">Save and see my dashboard</button>
</form><small>You can change these any time.</small>`,
      error ? 400 : 200,
    );
  }

  return {
    async login(req: Request): Promise<Response> {
      if (current(req)) return redirect("/account");
      return page(
        "Sign in",
        `<h1>Sign in to HuMun</h1><p>Use the Google account you'll connect your Analytics with.</p>
<a class="b p" href="/auth/google">Sign in with Google</a>
<small>HuMun only sees your name and email when you sign in. We never store a password.</small>`,
      );
    },

    async start(): Promise<Response> {
      const state = randomBytes(24).toString("base64url");
      return redirect(loginUrl(state), { "set-cookie": cookie(STATE, state, 600) });
    },

    async callback(req: Request): Promise<Response> {
      const q = new URL(req.url).searchParams;
      const clear = cookie(STATE, "", 0);
      if (q.get("error")) return redirect("/login", { "set-cookie": clear });

      const expected = Buffer.from(readCookie(req, STATE) ?? "");
      const given = Buffer.from(q.get("state") ?? "");
      if (!expected.length || expected.length !== given.length || !timingSafeEqual(expected, given) || !q.get("code")) {
        return page("Sign-in expired", `<h1>That sign-in expired.</h1><a class="b p" href="/login">Try again</a>`, 400, { "set-cookie": clear });
      }
      try {
        const who = await exchange(q.get("code")!);
        deps.accounts.upsertUser(who.sub, who.email, who.name);
        const sid = deps.accounts.createSession(who.sub);
        const res = redirect("/account");
        res.headers.append("set-cookie", clear);
        res.headers.append("set-cookie", cookie(SESSION, sid, SESSION_DAYS * 86400));
        return res;
      } catch (err) {
        await deps.alerts?.raise({ key: "sign-in", severity: "warning", title: "A client couldn't sign in", detail: errText(err) });
        return page("Couldn't sign in", `<h1>That didn't work.</h1><p>${esc(err instanceof Error ? err.message : "Unknown error")}</p><a class="b" href="/login">Try again</a>`, 502, { "set-cookie": clear });
      }
    },

    async account(req: Request): Promise<Response> {
      const user = current(req);
      if (!user) return redirect("/login");
      const client = user.clientId ? deps.clients.byId(user.clientId) : null;
      if (!client) return setupForm(user);

      const connect = `/connect/google?t=${encodeURIComponent(signToken(client.id))}`;
      const ga = client.gaProperty
        ? `Connected <small>(${esc(client.gaProperty)})</small> · <a href="${connect}">change</a>`
        : `<a class="b p" href="${connect}">Connect Google Analytics</a>`;
      const texts =
        client.plan === "plus"
          ? `${deps.clients.usedToday(client.id, localDate(client.timezone))} of ${client.textQaDailyCap} used today`
          : "Part of HuMun Plus";
      const saved = new URL(req.url).searchParams.get("saved") === "funnel";
      const dashboard = deps.counters
        ? await renderDashboard({ client, counters: deps.counters, publicBaseUrl: base })
        : "";
      return page(
        client.name,
        `<h1>${esc(client.name)}</h1>
${dashboard}
<p><a href="/account/focus">Change what HuMun focuses on</a></p>
<h2>Your funnel</h2>
<div class="panel"><p style="margin-top:0">The pages a customer passes through to buy, in order, one per line. HuMun watches where people drop off between them.</p>
${saved ? `<p class="up">Saved.</p>` : ""}
<form method="post" action="/account/funnel"><label for="funnel">Funnel pages</label><textarea id="funnel" name="funnel">${esc(client.funnel.join("\n"))}</textarea>
<button class="b" type="submit">Save funnel</button></form></div>
<h2>Plan</h2>
<div class="panel">${planPanel(client, new URL(req.url).searchParams.get("billing"), foundingOpen(deps.clients.foundingCount()), foundingCap() - deps.clients.foundingCount())}</div>
<h2>Account</h2>
<div class="panel"><dl><dt>Plan</dt><dd>${client.plan === "plus" ? "Plus" : "Basic"}</dd>
<dt>Texts to</dt><dd>${esc(client.phone)}</dd>
<dt>Text questions</dt><dd>${texts}</dd>
<dt>Summary emails</dt><dd>${client.emailOptOut ? "Off" : "On"} <form method="post" action="/account/email" style="display:inline"><input type="hidden" name="on" value="${client.emailOptOut ? "1" : "0"}"><button type="submit" style="background:none;border:0;color:#8FB4FF;cursor:pointer;font:inherit;padding:0 0 0 6px;text-decoration:underline">${client.emailOptOut ? "turn on" : "turn off"}</button></form></dd>
<dt>Signed in as</dt><dd>${esc(user.email)}</dd></dl></div>
<h2>Google Analytics</h2><p>${ga}</p>
<form method="post" action="/logout"><button class="b" type="submit">Sign out</button></form>`,
        200,
        {},
        true,
      );
    },

    async focusForm(req: Request): Promise<Response> {
      const user = current(req);
      const client = user?.clientId ? deps.clients.byId(user.clientId) : null;
      if (!client) return redirect("/login");
      return focusPage(client);
    },

    async focusSave(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const user = current(req);
      const client = user?.clientId ? deps.clients.byId(user.clientId) : null;
      if (!client) return redirect("/login");
      const f = new URLSearchParams(await req.text());
      const type = BUSINESS_TYPES.find(([v]) => v === f.get("type"));
      const goal = GOALS.find(([v]) => v === f.get("goal"));
      if (!type || !goal) return focusPage(client, "Pick an answer for the first two questions.");
      const rawTarget = (f.get("target") ?? "").replace(/[^\d]/g, "");
      const target = rawTarget ? Math.min(Number(rawTarget), 10_000_000) : null;
      deps.clients.setProfile(client.id, {
        businessType: type[0] as BusinessType,
        goal: goal[0] as Goal,
        winWord: type[2],
        monthlyTarget: target && target > 0 ? target : null,
      });
      const winPage = parseFunnelInput(f.get("winpage") ?? "")[0];
      if (winPage && winPage !== "/") {
        const steps = client.funnel.filter((p) => p !== winPage);
        deps.clients.setFunnel(client.id, [...(steps.length > 1 ? steps.slice(0, -1) : steps), winPage]);
      }
      return redirect("/account");
    },

    async emailToggle(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const user = current(req);
      const client = user?.clientId ? deps.clients.byId(user.clientId) : null;
      if (!client) return redirect("/login");
      const on = new URLSearchParams(await req.text()).get("on") === "1";
      deps.clients.setEmailOptOut(client.id, !on);
      return redirect("/account");
    },

    async funnel(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const user = current(req);
      const client = user?.clientId ? deps.clients.byId(user.clientId) : null;
      if (!client) return redirect("/login");
      const raw = new URLSearchParams(await req.text()).get("funnel") ?? "";
      const paths = parseFunnelInput(raw);
      deps.clients.setFunnel(client.id, paths.length ? paths : ["/"]);
      return redirect("/account?saved=funnel");
    },

    async setup(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const user = current(req);
      if (!user) return redirect("/login");
      if (user.clientId && deps.clients.byId(user.clientId)) return redirect("/account");

      const f = new URLSearchParams(await req.text());
      const name = (f.get("name") ?? "").trim().slice(0, 100);
      const rawPhone = f.get("phone") ?? "";
      const phone = normalizePhone(rawPhone);
      const tz = TIMEZONES.find(([v]) => v === f.get("tz"))?.[0] ?? "America/Denver";

      if (!name) return setupForm(user, "Enter your business name.", name, rawPhone);
      if (!phone) return setupForm(user, "Enter a mobile number like (801) 555-0123, or with + and country code.", name, rawPhone);
      if (deps.clients.byPhone(phone)) return setupForm(user, "That number is already on a HuMun account. Use another, or ask us to move it.", name, rawPhone);

      const client = deps.clients.add({ name, phone, timezone: tz });
      deps.accounts.linkClient(user.googleSub, client.id);
      return redirect("/account/focus");
    },

    async logout(req: Request): Promise<Response> {
      if (!sameOrigin(req)) return new Response("forbidden", { status: 403 });
      const sid = readCookie(req, SESSION);
      if (sid) deps.accounts.endSession(sid);
      return redirect("/login", { "set-cookie": cookie(SESSION, "", 0) });
    },
  };
}
