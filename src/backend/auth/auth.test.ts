// Sign-in safety: state check, sessions that expire and end, posts only from
// our own pages, and the one-time business setup.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ClientStore } from "../clients/client_store";
import { AccountStore, SESSION_DAYS } from "./account_store";
import { createAuthHandlers, normalizePhone, readCookie } from "./handlers";

process.env.APP_SECRET = "test-secret-that-is-long-enough-1234567890";
process.env.GOOGLE_CLIENT_ID = "id";
process.env.GOOGLE_CLIENT_SECRET = "secret";
process.env.PUBLIC_BASE_URL = "https://humun.example";
const BASE = "https://humun.example";

function setup() {
  const clients = new ClientStore(":memory:");
  const accounts = new AccountStore(":memory:");
  const h = createAuthHandlers({
    clients,
    accounts,
    publicBaseUrl: BASE,
    exchange: async () => ({ sub: "g-123", email: "owner@bakery.test", name: "Pat Owner" }),
  });
  return { clients, accounts, h };
}

const cookieOf = (res: Response, name: string) =>
  res.headers.getSetCookie().map((c) => c.split(";")[0]!).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

async function signIn(h: ReturnType<typeof setup>["h"]): Promise<string> {
  const start = await h.start();
  const state = cookieOf(start, "hm_state")!;
  const back = await h.callback(new Request(`${BASE}/auth/google/callback?code=abc&state=${state}`, { headers: { cookie: `hm_state=${state}` } }));
  assert.equal(back.headers.get("location"), "/account");
  return cookieOf(back, "hm_session")!;
}

describe("sign-in", () => {
  test("a forged or missing state is refused", async () => {
    const { h } = setup();
    const res = await h.callback(new Request(`${BASE}/auth/google/callback?code=abc&state=forged`, { headers: { cookie: "hm_state=real" } }));
    assert.equal(res.status, 400);
    assert.equal(cookieOf(res, "hm_session"), null);
  });

  test("session cookie is HttpOnly, Secure and SameSite", async () => {
    const { h } = setup();
    const start = await h.start();
    const state = cookieOf(start, "hm_state")!;
    const back = await h.callback(new Request(`${BASE}/auth/google/callback?code=abc&state=${state}`, { headers: { cookie: `hm_state=${state}` } }));
    const raw = back.headers.getSetCookie().find((c) => c.startsWith("hm_session="))!;
    assert.match(raw, /HttpOnly/);
    assert.match(raw, /Secure/);
    assert.match(raw, /SameSite=Lax/);
  });

  test("new user sets up a business once, then sees the account page", async () => {
    const { h, clients } = setup();
    const sid = await signIn(h);
    const headers = { cookie: `hm_session=${sid}` };

    const first = await h.account(new Request(`${BASE}/account`, { headers }));
    assert.match(await first.text(), /Create my account/);

    const post = (body: string, origin = BASE) =>
      h.setup(new Request(`${BASE}/account/setup`, { method: "POST", headers: { ...headers, origin, "content-type": "application/x-www-form-urlencoded" }, body }));

    assert.equal((await post("name=Bakery&phone=12", BASE)).status, 400);
    assert.equal((await post("name=Bakery&phone=8015550123", "https://evil.example")).status, 403);
    const ok = await post("name=Pat%27s+Bakery&phone=(801)+555-0123&tz=America/Denver");
    assert.equal(ok.headers.get("location"), "/account/focus", "new clients go to the questionnaire");

    const c = clients.byPhone("+18015550123");
    assert.equal(c?.name, "Pat's Bakery");
    assert.equal(c?.plan, "basic");
    const page = await (await h.account(new Request(`${BASE}/account`, { headers }))).text();
    assert.match(page, /Connect Google Analytics/);
    assert.match(page, /Pat&#39;s Bakery/, "business name is escaped");
  });

  test("sign out ends the session server-side", async () => {
    const { h, accounts } = setup();
    const sid = await signIn(h);
    assert.ok(accounts.sessionUser(sid));
    await h.logout(new Request(`${BASE}/logout`, { method: "POST", headers: { cookie: `hm_session=${sid}`, origin: BASE } }));
    assert.equal(accounts.sessionUser(sid), null);
  });

  test("sessions expire", () => {
    const { accounts } = setup();
    accounts.upsertUser("g-1", "a@b.test", null);
    const sid = accounts.createSession("g-1", 0);
    assert.ok(accounts.sessionUser(sid, 1000));
    assert.equal(accounts.sessionUser(sid, SESSION_DAYS * 86400_000 + 1), null);
  });
});

describe("helpers", () => {
  test("phone numbers normalise to E.164", () => {
    assert.equal(normalizePhone("(801) 555-0123"), "+18015550123");
    assert.equal(normalizePhone("1-801-555-0123"), "+18015550123");
    assert.equal(normalizePhone("+44 20 7946 0958"), "+442079460958");
    assert.equal(normalizePhone("555-0123"), null);
  });

  test("cookies are read by exact name", () => {
    const r = new Request(BASE, { headers: { cookie: "x_hm_session=bad; hm_session=good" } });
    assert.equal(readCookie(r, "hm_session"), "good");
  });
});
