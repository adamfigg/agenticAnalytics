// Who can sign in, and who is signed in.
//
// A user is a Google account (its stable `sub` id, never the email, which can
// change). Each user belongs to one client. Sessions are random ids in an
// HttpOnly cookie, stored here so signing out — or deleting a user — ends them
// at once. No passwords are ever stored.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  google_sub  TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  name        TEXT,
  client_id   TEXT,
  created_at  TEXT NOT NULL,
  last_login  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_client ON users(client_id);

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  google_sub  TEXT NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_sub ON sessions(google_sub);
`;

export const SESSION_DAYS = 30;

export interface User {
  googleSub: string;
  email: string;
  name: string | null;
  clientId: string | null;
}

interface Row {
  google_sub: string;
  email: string;
  name: string | null;
  client_id: string | null;
}

const toUser = (r: Row): User => ({ googleSub: r.google_sub, email: r.email, name: r.name, clientId: r.client_id });

export class AccountStore {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA);
  }

  /** Record a successful Google sign-in. Creates the user on first visit. */
  upsertUser(sub: string, email: string, name: string | null): User {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (google_sub, email, name, created_at, last_login) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(google_sub) DO UPDATE SET email = excluded.email, name = excluded.name, last_login = excluded.last_login`,
      )
      .run(sub, email, name, now, now);
    return this.user(sub)!;
  }

  user(sub: string): User | null {
    const r = this.db.prepare(`SELECT * FROM users WHERE google_sub = ?`).get(sub) as Row | undefined;
    return r ? toUser(r) : null;
  }

  linkClient(sub: string, clientId: string): void {
    this.db.prepare(`UPDATE users SET client_id = ? WHERE google_sub = ?`).run(clientId, sub);
  }

  createSession(sub: string, now = Date.now()): string {
    const id = randomBytes(32).toString("base64url");
    this.db.prepare(`INSERT INTO sessions (id, google_sub, expires_at) VALUES (?, ?, ?)`).run(id, sub, now + SESSION_DAYS * 86400_000);
    // Opportunistic sweep, so expired rows never pile up.
    this.db.prepare(`DELETE FROM sessions WHERE expires_at < ?`).run(now);
    return id;
  }

  /** The signed-in user for a session id, or null when missing or expired. */
  sessionUser(id: string | null | undefined, now = Date.now()): User | null {
    if (!id || id.length > 100) return null;
    const r = this.db
      .prepare(`SELECT u.* FROM sessions s JOIN users u ON u.google_sub = s.google_sub WHERE s.id = ? AND s.expires_at > ?`)
      .get(id, now) as Row | undefined;
    return r ? toUser(r) : null;
  }

  endSession(id: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  close(): void {
    this.db.close();
  }
}
