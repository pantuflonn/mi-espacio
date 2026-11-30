/** Environment for unit tests: a throwaway data directory and encryption key. Import first. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mi-espacio-test-"));
process.env.DATA_DIR = dataDir;
process.env.TOKEN_ENCRYPTION_KEY ??= crypto.randomBytes(32).toString("base64");
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.STORAGE_MODE ??= "drive";
