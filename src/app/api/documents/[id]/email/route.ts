import type { NextRequest } from "next/server";
import { MAX_ATTACHMENT_BYTES, buildMime, parseRecipients, sendMail } from "@/server/google/gmail";
import { HttpError, json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { documentContent } from "@/server/workspace";

export const runtime = "nodejs";

/** Sends the document as an attachment through the user's Gmail. Drive sharing is not touched. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<{ to?: unknown; subject?: unknown; message?: unknown }>(req);
  const to = parseRecipients(body.to);
  const { doc, bytes, mime } = await documentContent(user, (await params).id);
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new HttpError(413, "too_large", "El documento es demasiado grande para adjuntarlo en Gmail (máx. 17 MB)");
  const subject = typeof body.subject === "string" && body.subject.trim() ? body.subject.slice(0, 200) : doc.fileName;
  const text = typeof body.message === "string" ? body.message.slice(0, 10000) : "";
  const sent = await sendMail(user.id, buildMime({ to, subject, text, fileName: doc.fileName, mime, bytes }));
  return json({ ok: true, id: sent.id, to });
});
