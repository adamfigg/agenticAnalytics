// "Sign in with Google" for HuMun accounts.
//
// Deliberately separate from the Analytics connection: signing in asks only
// for the user's name and email (openid email profile — non-sensitive scopes).
// Reading Analytics is a second, explicit step the client takes on purpose.
import { cfg } from "../connect/google";

export const LOGIN_PATH = "/auth/google/callback";

export function loginUrl(state: string): string {
  const { id, redirect } = cfg(LOGIN_PATH);
  const q = new URLSearchParams({
    client_id: id,
    redirect_uri: redirect,
    response_type: "code",
    scope: "openid email profile",
    prompt: "select_account",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string | null;
}

/** Trade the callback code for the signed-in Google identity. */
export async function exchangeLogin(code: string): Promise<GoogleIdentity> {
  const { id, secret, redirect } = cfg(LOGIN_PATH);
  const tok = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: "authorization_code" }),
  });
  const t = (await tok.json().catch(() => ({}))) as { access_token?: string; error_description?: string; error?: string };
  if (!tok.ok || !t.access_token) throw new Error(`Google sign-in failed: ${t.error_description ?? t.error ?? tok.status}`);

  // Ask Google directly who this is, over TLS, rather than trusting a token we'd have to verify ourselves.
  const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${t.access_token}` } });
  const u = (await res.json().catch(() => ({}))) as { sub?: string; email?: string; email_verified?: boolean; name?: string };
  if (!res.ok || !u.sub || !u.email) throw new Error("Google didn't return an account.");
  if (u.email_verified !== true) throw new Error("That Google account's email isn't verified.");
  return { sub: u.sub, email: u.email, name: u.name ?? null };
}
