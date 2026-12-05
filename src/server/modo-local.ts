import { db } from "./db";
import { isDesktop } from "./escritorio";
import { HttpError } from "./http";
import { emptyTrash } from "./papelera";
import { setActiveUser, upsertUser, plainUser, type User } from "./session";
import { giveOwnStore } from "./storage";
import { allDocuments, allFolders, coverContent, createFolder, deleteFolder, documentContent, setCover, uploadDocument } from "./workspace";
import { GUEST_EMAIL, GUEST_PREF, isGuest } from "./cloud/gate";
import { cloudLoginRequired } from "./cloud/config";

/**
 * Modo local (0.4.1): using Miiseik without a Google account, on this PC only (gate.ts › isGuest).
 *
 * - «Usar sin cuenta» on the entrance (and in «Cambiar de cuenta») opens the PC's «Usuario local».
 *   It has its own documents, folders and profile; nothing goes to the internet and there are no
 *   people, follows or comments.
 * - «Entrar con Google» from there takes everything to the Google account: if that account isn't on
 *   this PC yet, the Usuario local simply becomes it (cloud/session.ts › accountFor, nothing is
 *   copied); if it already is (it was used here before), the folders and documents are copied into
 *   it, with their covers, and then removed from modo local (moveGuestInto).
 */

/** Opens modo local (creating the Usuario local the first time) and makes it the account in use. */
export function enterLocalMode(): User {
  if (!isDesktop() || !cloudLoginRequired()) throw new HttpError(404, "not_available", "El modo local es de la app de escritorio.");
  let row = db().prepare("SELECT id, email, name, picture FROM users WHERE email = ?").get(GUEST_EMAIL) as User | undefined;
  if (!row) {
    const others = db().prepare("SELECT 1 FROM users LIMIT 1").get();
    row = upsertUser(GUEST_EMAIL, "Usuario local", null);
    // The PC's first account keeps the usual store (DATA_DIR/local-drive): a later one gets its own.
    if (others) giveOwnStore(row.id);
  }
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, '1')").run(row.id, GUEST_PREF);
  setActiveUser(row.id);
  return plainUser(row);
}

export function isGuestUser(user: Pick<User, "id">): boolean {
  return isGuest(user.id);
}

export interface MoveResult {
  folders: number;
  documents: number;
  failed: number;
}

/**
 * Copies modo local's folders (with the ones inside them) and documents, with their covers, into
 * `target`, then removes them from modo local. A folder named like one the account already has on
 * Inicio is added as «<name> (modo local)». If something can't be copied, modo local keeps all of
 * it (nothing is lost; what was copied stays in the account too).
 */
export async function moveGuestInto(guest: User, target: User): Promise<MoveResult> {
  const folders = allFolders(guest); // parents before the folders inside them
  if (folders.length === 0) return { folders: 0, documents: 0, failed: 0 };
  const taken = new Set(allFolders(target).filter((f) => !f.parentId).map((f) => f.name.toLowerCase()));
  const map = new Map<string, string>();
  let failed = 0;
  let docs = 0;
  for (const f of folders) {
    const parent = f.parentId ? map.get(f.parentId) : null;
    if (f.parentId && !parent) {
      failed++;
      continue;
    }
    let name = f.name;
    if (!f.parentId && taken.has(name.toLowerCase())) name = `${f.name} (modo local)`.slice(0, 120);
    try {
      const created = await createFolder(target, name, parent ?? null);
      map.set(f.id, created.id);
      if (f.coverVersion) await copyCover(guest, target, "folder", f.id, created.id);
    } catch {
      failed++;
    }
  }
  for (const d of allDocuments(guest)) {
    const folderId = map.get(d.folderId);
    if (!folderId) {
      failed++;
      continue;
    }
    try {
      const { bytes } = await documentContent(guest, d.id);
      const created = await uploadDocument(target, folderId, `${d.title}.${d.ext}`, bytes);
      if (d.coverVersion) await copyCover(guest, target, "document", d.id, created.id);
      docs++;
    } catch {
      failed++;
    }
  }
  if (failed === 0) {
    for (const f of folders.filter((x) => !x.parentId)) await deleteFolder(guest, f.id);
    await emptyTrash(guest);
  }
  return { folders: map.size, documents: docs, failed };
}

async function copyCover(from: User, to: User, kind: "folder" | "document", fromId: string, toId: string) {
  try {
    const c = await coverContent(from, kind, fromId);
    await setCover(to, kind, toId, c.bytes, c.mime);
  } catch {
    /* without its cover: the document itself is what matters */
  }
}

/** Leaves modo local's mark on an account that became a Google one (it adopted the Usuario local). */
export function forgetGuestMark(userId: string) {
  db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = ?").run(userId, GUEST_PREF);
}
