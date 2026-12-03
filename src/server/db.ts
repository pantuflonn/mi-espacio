import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config";

/**
 * Auxiliary database (SQLite, through Node's built-in `node:sqlite`: no native module to compile).
 * It holds only metadata: accounts and their sign-in identities, the organisation of folders and
 * documents, their storage ids (this PC and/or Google Drive), covers, ordering, recents,
 * preferences, follows, sessions and the encrypted tokens of connected services. Document
 * contents and cover images live in storage, never here.
 */

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    picture TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    user_agent TEXT
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE oauth_states (
    state TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    user_id TEXT,
    return_to TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE google_grants (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('drive', 'gmail')),
    refresh_token_enc TEXT,
    access_token_enc TEXT,
    access_expires_at INTEGER NOT NULL DEFAULT 0,
    scope TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind)
  );
  CREATE TABLE app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE workspaces (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    root_remote_id TEXT NOT NULL,
    covers_remote_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    cover_remote_id TEXT,
    cover_mime TEXT,
    cover_updated_at INTEGER,
    sort_index REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE INDEX folders_user ON folders(user_id, deleted_at, sort_index);
  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL REFERENCES folders(id),
    title TEXT NOT NULL,
    ext TEXT NOT NULL,
    mime TEXT NOT NULL,
    remote_id TEXT NOT NULL,
    remote_revision TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    content_version INTEGER NOT NULL DEFAULT 1,
    cover_remote_id TEXT,
    cover_mime TEXT,
    cover_updated_at INTEGER,
    sort_index REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    content_updated_at INTEGER NOT NULL,
    last_opened_at INTEGER,
    editing_session TEXT,
    editing_label TEXT,
    editing_heartbeat_at INTEGER,
    deleted_at INTEGER
  );
  CREATE INDEX documents_folder ON documents(folder_id, deleted_at, sort_index);
  CREATE INDEX documents_user_recent ON documents(user_id, deleted_at, content_updated_at);
  CREATE TABLE preferences (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  `,
  // 2: accounts with sign-in identities, connected services, follows, and where each document is kept
  `
  CREATE TABLE identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER,
    PRIMARY KEY (provider, subject)
  );
  CREATE INDEX identities_user ON identities(user_id);
  ALTER TABLE users ADD COLUMN last_login_at INTEGER;
  ALTER TABLE oauth_states ADD COLUMN nonce TEXT;
  CREATE TABLE connections (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    account_id TEXT NOT NULL,
    account_name TEXT NOT NULL DEFAULT '',
    account_url TEXT,
    avatar_url TEXT,
    scope TEXT NOT NULL DEFAULT '',
    access_token_enc TEXT,
    refresh_token_enc TEXT,
    access_expires_at INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    connected_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, provider)
  );
  CREATE UNIQUE INDEX connections_account ON connections(provider, account_id);
  CREATE TABLE follows (
    follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (follower_id, followee_id),
    CHECK (follower_id != followee_id)
  );
  CREATE INDEX follows_followee ON follows(followee_id);
  ALTER TABLE documents ADD COLUMN storage_choice TEXT NOT NULL DEFAULT 'local';
  ALTER TABLE documents ADD COLUMN drive_id TEXT;
  ALTER TABLE documents ADD COLUMN drive_revision TEXT;
  ALTER TABLE documents ADD COLUMN drive_version INTEGER;
  ALTER TABLE documents ADD COLUMN drive_status TEXT;
  ALTER TABLE documents ADD COLUMN drive_error TEXT;
  ALTER TABLE documents ADD COLUMN drive_synced_at INTEGER;
  ALTER TABLE folders ADD COLUMN drive_id TEXT;
  CREATE TABLE drive_mirrors (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    root_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // 3: comments on documents in Favoritos (kept here, never written into the document)
  `
  CREATE TABLE favorite_comments (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES favorite_comments(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    anchor TEXT,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE INDEX favorite_comments_doc ON favorite_comments(doc_id, deleted_at, created_at);
  `,
  // 4: people: unique usernames, private profiles with follow requests, blocks, reports,
  // suspended accounts, and the folders each person shows on their profile
  `
  ALTER TABLE users ADD COLUMN username TEXT;
  CREATE UNIQUE INDEX users_username ON users(username);
  ALTER TABLE users ADD COLUMN suspended_at INTEGER;
  ALTER TABLE users ADD COLUMN suspended_reason TEXT;
  ALTER TABLE folders ADD COLUMN on_profile INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE follow_requests (
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (requester_id, target_id),
    CHECK (requester_id != target_id)
  );
  CREATE INDEX follow_requests_target ON follow_requests(target_id, created_at);
  CREATE TABLE blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id),
    CHECK (blocker_id != blocked_id)
  );
  CREATE INDEX blocks_blocked ON blocks(blocked_id);
  CREATE TABLE reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    comment_id TEXT REFERENCES favorite_comments(id) ON DELETE SET NULL,
    reason TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    snapshot TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT
  );
  CREATE INDEX reports_status ON reports(status, created_at);
  `,
  // 5: the readable copy of each document in Documentos › Miiseik documentos (pc-folder.ts), and
  // what each account published in the cloud (cloud/publish.ts)
  `
  CREATE TABLE pc_folders (
    folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dir TEXT NOT NULL
  );
  CREATE TABLE pc_copies (
    doc_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL,
    version INTEGER NOT NULL,
    mtime_ms REAL NOT NULL,
    size INTEGER NOT NULL,
    sha TEXT NOT NULL,
    written_at INTEGER NOT NULL
  );
  CREATE INDEX pc_copies_user ON pc_copies(user_id);
  CREATE TABLE cloud_published (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('folder', 'doc')),
    local_id TEXT NOT NULL,
    cloud_id TEXT NOT NULL,
    content_key TEXT,
    content_version INTEGER,
    cover_key TEXT,
    cover_version INTEGER,
    PRIMARY KEY (user_id, kind, local_id)
  );
  `,
  // 6 (0.3.7): folders inside folders (parent_id; Inicio shows only the ones without a parent) and the
  // app's own Papelera: what went there with a folder remembers which (trashed_by), and where its
  // copy in Documentos › Miiseik documentos was put aside (pc_trash).
  `
  ALTER TABLE folders ADD COLUMN parent_id TEXT REFERENCES folders(id);
  CREATE INDEX folders_parent ON folders(user_id, parent_id, deleted_at, sort_index);
  ALTER TABLE folders ADD COLUMN trashed_by TEXT;
  ALTER TABLE documents ADD COLUMN trashed_by TEXT;
  UPDATE documents SET trashed_by = folder_id
    WHERE deleted_at IS NOT NULL AND folder_id IN (SELECT f.id FROM folders f WHERE f.deleted_at = documents.deleted_at);
  CREATE TABLE pc_trash (
    kind TEXT NOT NULL CHECK (kind IN ('folder', 'document')),
    item_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rel_path TEXT NOT NULL,
    PRIMARY KEY (kind, item_id)
  );
  `,
];

let instance: DatabaseSync | null = null;

export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

/** Runs `fn` in one transaction: everything or nothing. */
export function transaction<T>(fn: () => T, database: DatabaseSync = db()): T {
  database.exec("BEGIN");
  try {
    const out = fn();
    database.exec("COMMIT");
    return out;
  } catch (e) {
    database.exec("ROLLBACK");
    throw e;
  }
}

function migrate(db: DatabaseSync) {
  const current = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(() => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    }, db);
  }
}

/** The process-wide database in DATA_DIR/app.db. */
export function db(): DatabaseSync {
  if (!instance) {
    const g = globalThis as unknown as { __miEspacioDb?: DatabaseSync };
    instance = g.__miEspacioDb ?? openDatabase(path.join(config.dataDir, "app.db"));
    g.__miEspacioDb = instance;
  }
  return instance;
}

export function now(): number {
  return Date.now();
}
