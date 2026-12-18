// The two Twilio pieces the texting line needs: proving an inbound webhook
// really came from Twilio, and sending a reply. Raw REST, like delivery/sms.ts.
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Twilio signs every webhook: HMAC-SHA1 over the full public URL followed by
 * each POST parameter (sorted by name) as name+value, keyed with the auth token.
 * Without this check anyone who finds the URL could text "as" a client and
 * spend their allowance, or read their numbers back.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k], url);
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function verifyTwilio(authToken: string, url: string, params: Record<string, string>, given: string | null): boolean {
  if (!given) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(given);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** Two SMS segments. Long enough for a real answer, short enough to read at a glance. */
export const REPLY_LIMIT = 320;

export async function sendText(to: string, body: string): Promise<{ ok: boolean; reason?: string }> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const token = process.env.TWILIO_AUTH_TOKEN?.trim();
  const from = process.env.TWILIO_FROM_NUMBER?.trim();
  if (!sid || !token || !from) return { ok: false, reason: "Twilio is not configured in .env" };

  const text = body.length > REPLY_LIMIT ? body.slice(0, REPLY_LIMIT - 1).trimEnd() + "…" : body;
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ To: to, From: from, Body: text }),
  });
  if (res.ok) return { ok: true };
  const p = (await res.json().catch(() => ({}))) as { message?: string; code?: number };
  return { ok: false, reason: `${p.message ?? res.status}${p.code ? ` (Twilio ${p.code})` : ""}` };
}
