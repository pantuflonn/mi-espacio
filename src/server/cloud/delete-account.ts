import { db } from "../db";
import { deleteConnection, getConnection } from "../connections/store";
import { HttpError } from "../http";
import type { User } from "../session";
import { CLOUD_PROVIDER } from "./gate";
import { deleteCloudFile } from "./files";
import { cloudRequest } from "./request";
import { cloudSession } from "./session";

/** The Google account an account of this PC entered with (session.ts › LINKED). */
const LINKED = "linked.cloudId";

/**
 * Ajustes › Cuenta › «Eliminar cuenta»: deletes the person's Miiseik account on the internet (the
 * profile, followers, requests, blocks, what they showed and their comments) and their files in the
 * Worker. Nothing of this PC's documents is touched: they stay in Documentos › Miiseik documentos and
 * in the app. What was shown on the profile stops being shown here too (so entering again doesn't
 * put it back up), and the session on this PC closes. Entering again with the same Google account
 * comes back to these documents with a new, empty profile.
 */
export async function deleteCloudAccount(user: User): Promise<void> {
  if (!getConnection(user.id, CLOUD_PROVIDER)) throw new HttpError(409, "cloud_signed_out", "Para eliminar tu cuenta, primero entrá con Google.");
  const { token, uid } = await cloudSession(user);
  // The files first (only the owner can delete them, and only while the account exists).
  const [profiles, folders, docs] = await Promise.all([
    cloudRequest<{ avatar_key: string | null; banner_key: string | null; background_key: string | null }[]>(
      `/rest/v1/profiles?id=eq.${uid}&select=avatar_key,banner_key,background_key`,
      { token },
    ),
    cloudRequest<{ cover_key: string | null }[]>(`/rest/v1/published_folders?owner_id=eq.${uid}&select=cover_key`, { token }),
    cloudRequest<{ content_key: string | null; cover_key: string | null }[]>(`/rest/v1/published_docs?owner_id=eq.${uid}&select=content_key,cover_key`, { token }),
  ]);
  const keys = [
    ...profiles.flatMap((p) => [p.avatar_key, p.banner_key, p.background_key]),
    ...folders.map((f) => f.cover_key),
    ...docs.flatMap((d) => [d.content_key, d.cover_key]),
  ].filter((k): k is string => !!k && k.startsWith(`${uid}/`));
  // A file that can't be deleted now stays unreadable anyway: nobody's profile points at it any more.
  for (const key of keys) await deleteCloudFile(user, key).catch(() => undefined);
  await cloudRequest("/rest/v1/rpc/delete_my_account", { method: "POST", token, body: {} });
  forgetCloudHere(user);
}

/** This PC forgets the deleted account: its session, what it showed and its cloud copies. */
export function forgetCloudHere(user: User) {
  const d = db();
  deleteConnection(user.id, CLOUD_PROVIDER);
  d.prepare("DELETE FROM preferences WHERE user_id = ? AND (key LIKE 'cloud.%' OR key IN (?, 'profile.showcase', 'profile.bio'))").run(user.id, LINKED);
  d.prepare("UPDATE folders SET on_profile = 0 WHERE user_id = ?").run(user.id);
  try {
    d.prepare("DELETE FROM cloud_published WHERE user_id = ?").run(user.id);
  } catch {
    /* a database from before 0.3.2 */
  }
}
