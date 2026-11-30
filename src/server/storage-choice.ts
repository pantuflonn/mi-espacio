import { config } from "./config";
import { db } from "./db";

/**
 * Where each person keeps their documents, on a server published online (STORAGE_MODE=online):
 *
 * - `device`: a folder of their own computer, opened and written by their browser (the page and
 *   its service worker, src/client/device). The server never receives those documents: it keeps
 *   only copies of what the person shows on their profile (Favoritos, folders shown there), so
 *   others can read them while that computer is off.
 * - `drive`: their own Google Drive, through the server (the `drive` mode, per person).
 *
 * In the other modes there is nothing to choose: `local` keeps everything on this PC's disk and
 * `drive` keeps every account's documents in its own Drive.
 */
export type StorageWhere = "device" | "drive";

export function storageWhere(userId: string): StorageWhere | null {
  if (config.storageMode === "drive") return "drive";
  if (config.storageMode !== "online") return null;
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'storage.where'").get(userId) as { value: string } | undefined;
  return row?.value === "device" || row?.value === "drive" ? row.value : null;
}

export function writeStorageWhere(userId: string, where: StorageWhere) {
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, 'storage.where', ?)").run(userId, where);
}

/** Online mode, documents on the person's computer: the server keeps only what they publish. */
export function keepsOnDevice(userId: string): boolean {
  return config.storageMode === "online" && storageWhere(userId) === "device";
}
