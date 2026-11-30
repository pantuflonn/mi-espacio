import path from "node:path";
import { config } from "../config";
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
  if (config.storageMode === "local") return new LocalStorage(path.join(config.dataDir, "local-drive"));
  if (keepsOnDevice(userId)) return new LocalStorage(path.join(config.dataDir, "publicados", userId));
  return new DriveStorage((force) => accessToken(userId, "drive", force));
}
