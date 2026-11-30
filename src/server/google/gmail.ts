import { HttpError } from "../http";
import { accessToken } from "./oauth";

/**
 * Sends a document by e-mail through the Gmail API (`gmail.send` only). The file goes as an
 * attachment: Drive sharing is never changed, so nothing becomes public or shared.
 */

const GMAIL = () => process.env.GMAIL_API_BASE ?? "https://gmail.googleapis.com";
/** Gmail's limit for a message is 25 MB; attachments grow by a third in base64. */
export const MAX_ATTACHMENT_BYTES = 17 * 1024 * 1024;

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function parseRecipients(raw: unknown): string[] {
  if (typeof raw !== "string") throw new HttpError(400, "bad_request", "Indicá al menos un destinatario");
  const list = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 0) throw new HttpError(400, "bad_request", "Indicá al menos un destinatario");
  if (list.length > 20) throw new HttpError(400, "bad_request", "Como máximo 20 destinatarios");
  const bad = list.find((e) => !EMAIL.test(e));
  if (bad) throw new HttpError(400, "bad_request", `Dirección inválida: ${bad}`);
  return list;
}

function encodeHeader(value: string): string {
  // RFC 2047 for non-ASCII subjects and names; strip CR/LF so no header can be injected.
  const clean = value.replace(/[\r\n]+/g, " ").trim();
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

export function buildMime(opts: { to: string[]; subject: string; text: string; fileName: string; mime: string; bytes: Buffer }): string {
  const boundary = `ws_${Math.random().toString(36).slice(2)}`;
  const name = encodeHeader(opts.fileName).replace(/"/g, "");
  const wrap = (b64: string) => b64.replace(/.{1,76}/g, "$&\r\n");
  return [
    `To: ${opts.to.join(", ")}`,
    `Subject: ${encodeHeader(opts.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap(Buffer.from(opts.text, "utf8").toString("base64")),
    `--${boundary}`,
    `Content-Type: ${opts.mime}; name="${name}"`,
    `Content-Disposition: attachment; filename="${name}"`,
    "Content-Transfer-Encoding: base64",
    "",
    wrap(opts.bytes.toString("base64")),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

export async function sendMail(userId: string, mimeMessage: string): Promise<{ id: string }> {
  const token = await accessToken(userId, "gmail");
  const res = await fetch(`${GMAIL()}/gmail/v1/users/me/messages/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ raw: Buffer.from(mimeMessage, "utf8").toString("base64url") }),
  }).catch(() => null);
  if (!res) throw new HttpError(503, "gmail_unreachable", "No se pudo contactar a Gmail");
  if (res.status === 401 || res.status === 403) throw new HttpError(401, "gmail_not_connected", "Gmail rechazó el permiso: volvé a conectar Gmail en Ajustes");
  if (!res.ok) throw new HttpError(502, "gmail_error", `Gmail no pudo enviar el correo (${res.status})`);
  return (await res.json()) as { id: string };
}
