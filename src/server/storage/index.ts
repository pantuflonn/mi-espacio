import path from "node:path";
import { config } from "../config";
import { db } from "../db";
import { accessToken } from "../google/oauth";
import { keepsOnDevice } from "../storage-choice";
import { DriveStorage } from "./drive";
import { LocalStorage } from "./local";
import type { StorageProvider } from "./types";

/**
 * The storage backend for a user: their Google Drive, or the local store on this PC. Online, for
 * someone who keeps their documents on their own computer, the server's store holds only the
 * copies of what they show on their profile (data/publicados/<account>), nothing else.
 */
export function storageFor(userId: string): StorageProvider {
  if (config.storageMode === "local") return new LocalStorage(localStoreDir(userId));
  if (keepsOnDevice(userId)) return new LocalStorage(path.join(config.dataDir, "publicados", userId));
  return new DriveStorage((force) => accessToken(userId, "drive", force));
}

/**
 * Where this PC keeps an account's documents (local mode). The first account on the PC uses
 * DATA_DIR/local-drive, as always; an account added later in the desktop app (Cambiar de cuenta)
 * gets its own store (DATA_DIR/cuentas/<id>/local-drive), so no account sees another's documents.
 */
export function localStoreDir(userId: string): string {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'storage.localDir'").get(userId) as { value: string } | undefined;
  const rel = row?.value && !path.isAbsolute(row.value) && !row.value.split(/[\\/]/).includes("..") ? row.value : "local-drive";
  return path.join(config.dataDir, rel);
}

/** A separate store for an account added to this PC after the first one. */
export function giveOwnStore(userId: string) {
  db().prepare("INSERT OR IGNORE INTO preferences (user_id, key, value) VALUES (?, 'storage.localDir', ?)").run(userId, `cuentas/${userId}/local-drive`);
}
