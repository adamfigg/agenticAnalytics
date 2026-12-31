// Google sign-in for a client's Google Analytics, over raw REST.
//
// We ask for one scope — analytics.readonly — and nothing else. We can read
// their reports; we cannot change their GA setup, see their email, or touch
// anything else in their Google account. Say exactly that on the consent page.
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ADMIN_URL = "https://analyticsadmin.googleapis.com/v1beta/accountSummaries";

export const GA_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";

/** Client id, secret and the full redirect URI for a callback path on this server. */
export function cfg(path = "/oauth/google/callback"): { id: string; secret: string; redirect: string } {
  const id = process.env.GOOGLE_CLIENT_ID?.trim();
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/$/, "");
  const missing = [!id && "GOOGLE_CLIENT_ID", !secret && "GOOGLE_CLIENT_SECRET", !base && "PUBLIC_BASE_URL"].filter(Boolean);
  if (missing.length) throw new Error(`not set in .env: ${missing.join(", ")}`);
  return { id: id!, secret: secret!, redirect: `${base}${path}` };
}

/** Where to send the client's browser. `state` is our signed token. */
export function authUrl(state: string): string {
  const { id, redirect } = cfg();
  const q = new URLSearchParams({
    client_id: id,
    redirect_uri: redirect,
    response_type: "code",
    scope: GA_SCOPE,
    // offline + consent: guarantees a refresh token, so we can answer a text at
    // 2am without the client being at a browser.
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state,
  });
  return `${AUTH_URL}?${q}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

async function tokenCall(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const body = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || body.error) {
    throw new Error(`Google token error: ${body.error_description ?? body.error ?? res.status}`);
  }
  return body;
}

/** Trade the one-time code from the callback for a refresh token. */
export async function exchangeCode(code: string): Promise<{ refreshToken: string; accessToken: string }> {
  const { id, secret, redirect } = cfg();
  const t = await tokenCall({ code, client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: "authorization_code" });
  if (!t.refresh_token || !t.access_token) {
    throw new Error("Google did not return a refresh token. Remove HuMun from the Google account's third-party access and connect again.");
  }
  if (!t.scope?.includes(GA_SCOPE)) {
    throw new Error("Analytics access was not granted. Connect again and leave the Analytics box ticked.");
  }
  return { refreshToken: t.refresh_token, accessToken: t.access_token };
}

// Access tokens last an hour; cache them so a burst of texts costs one refresh.
const cache = new Map<string, { token: string; until: number }>();

export async function accessToken(refreshToken: string): Promise<string> {
  const hit = cache.get(refreshToken);
  if (hit && hit.until > Date.now()) return hit.token;
  const { id, secret } = cfg();
  const t = await tokenCall({ refresh_token: refreshToken, client_id: id, client_secret: secret, grant_type: "refresh_token" });
  cache.set(refreshToken, { token: t.access_token!, until: Date.now() + ((t.expires_in ?? 3600) - 120) * 1000 });
  return t.access_token!;
}

export interface GaProperty {
  /** "properties/123456789" */
  property: string;
  name: string;
  account: string;
}

/** Every GA4 property the signed-in Google user can read. */
export async function listProperties(token: string): Promise<GaProperty[]> {
  const out: GaProperty[] = [];
  let pageToken = "";
  do {
    const res = await fetch(`${ADMIN_URL}?pageSize=200${pageToken ? `&pageToken=${pageToken}` : ""}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as {
      accountSummaries?: { displayName: string; propertySummaries?: { property: string; displayName: string }[] }[];
      nextPageToken?: string;
      error?: { message: string };
    };
    if (!res.ok) throw new Error(`Google Analytics Admin API: ${body.error?.message ?? res.status}`);
    for (const a of body.accountSummaries ?? []) {
      for (const p of a.propertySummaries ?? []) out.push({ property: p.property, name: p.displayName, account: a.displayName });
    }
    pageToken = body.nextPageToken ?? "";
  } while (pageToken);
  return out;
}
