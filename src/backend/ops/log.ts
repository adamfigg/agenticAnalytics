// One structured log line per event: JSON on stdout, so any host (Railway,
// Render, Fly) can search and filter it. Never log a visitor's details, a full
// phone number, an email address, a token or a message body — `mask` exists so
// that rule is easy to keep.
export type Level = "info" | "warn" | "error";

export function log(level: Level, event: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/** +18015550123 -> +1•••••0123 ; owner@bakery.com -> o•••@bakery.com */
export function mask(v: string | null | undefined): string {
  if (!v) return "";
  if (v.includes("@")) {
    const [user, domain] = v.split("@");
    return `${user!.slice(0, 1)}•••@${domain}`;
  }
  return v.length > 6 ? `${v.slice(0, 2)}•••••${v.slice(-4)}` : "•••";
}

export const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
