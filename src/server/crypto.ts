import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";

/** Random URL-safe id. */
export function randomId(bytes = 16): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

let localKey: Buffer | null = null;

/**
 * In local mode without TOKEN_ENCRYPTION_KEY, a key made once for this PC and kept in DATA_DIR
 * (readable only by this user), so connected services work without editing settings files.
 */
function localModeKey(): Buffer {
  if (localKey) return localKey;
  const file = path.join(config.dataDir, "secret.key");
  try {
    const raw = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
    if (raw.length === 32) return (localKey = raw);
  } catch {
    /* not made yet */
  }
  const raw = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, raw.toString("base64"), { mode: 0o600, flag: "wx" });
  } catch (e) {
    // Another request made it a moment ago: use that one.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    return (localKey = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64"));
  }
  return (localKey = raw);
}

function key(): Buffer {
  if (!config.tokenEncryptionKey && config.storageMode === "local") return localModeKey();
  const raw = Buffer.from(config.tokenEncryptionKey, config.tokenEncryptionKey.includes("-") || config.tokenEncryptionKey.includes("_") ? "base64url" : "base64");
  if (raw.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY debe tener 32 bytes (base64).");
  return raw;
}

/** AES-256-GCM: `v1.<iv>.<tag>.<ciphertext>` (base64url). Used for OAuth tokens at rest. */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string): string {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || ct === undefined) throw new Error("token cifrado inválido");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

/** PKCE (RFC 7636) verifier and S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomId(48);
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}
