import { db, now, transaction } from "./db";
import { HttpError, badRequest, notFound } from "./http";
import { driveOnly, driveStorage, followDocument, followFolder } from "./mirror";
import { pcForgetTrash } from "./pc-folder";
import { publishSoonIfAny } from "./cloud/publish";
import type { User } from "./session";
import { keepsOnDevice } from "./storage-choice";
import { ensureWorkspace, folderPathName, folderTree, getPreference, setPreference } from "./workspace";
import type { TrashDTO, TrashItemDTO } from "@/shared/types";

/**
 * Ajustes › Papelera (0.3.7): the app's own trash, not Windows'. Deleting a document or a folder
 * sends it here: it leaves the app's lists but nothing is erased (the file stays in this PC's store,
 * marked as in the trash; its copy in Documentos › Miiseik documentos waits in `.papelera`).
 *
 * - Restaurar: it goes back where it was. If the folder it was in is in the Papelera too, that folder
 *   comes back as well (with what went with it), so there is a place to go back to.
 * - Eliminar para siempre / Vaciar papelera: then it is erased, with its history.
 * - «Vaciar sola» (off until the person turns it on): what has been here more than 7 days goes for good.
 *
 * A folder goes with everything inside it: those rows remember it (`trashed_by`), and the Papelera
 * shows only the folder. Something deleted on its own before its folder was deleted is its own entry.
 */

export const TRASH_DAYS = 7;
const DAY = 24 * 60 * 60 * 1000;
const AUTO_KEY = "trash.autoEmpty";

interface FRow {
  id: string;
  name: string;
  parent_id: string | null;
  remote_id: string;
  cover_remote_id: string | null;
  deleted_at: number | null;
  trashed_by: string | null;
}

interface DRow {
  id: string;
  folder_id: string;
  title: string;
  ext: string;
  remote_id: string;
  cover_remote_id: string | null;
  storage_choice: string;
  drive_id: string | null;
  deleted_at: number | null;
  trashed_by: string | null;
}

function requireLibrary(user: User) {
  if (keepsOnDevice(user.id)) throw new HttpError(409, "not_here", "Tus documentos están en tu carpeta: su papelera está ahí (.mi-espacio › papelera).");
}

export function autoEmptyOn(user: User): boolean {
  return getPreference(user, AUTO_KEY) === "1";
}

export function setAutoEmpty(user: User, on: boolean) {
  setPreference(user, AUTO_KEY, on ? "1" : "0");
}

const folderRow = (userId: string, id: string) =>
  db().prepare("SELECT id, name, parent_id, remote_id, cover_remote_id, deleted_at, trashed_by FROM folders WHERE id = ? AND user_id = ?").get(id, userId) as FRow | undefined;
const docRow = (userId: string, id: string) =>
  db()
    .prepare("SELECT id, folder_id, title, ext, remote_id, cover_remote_id, storage_choice, drive_id, deleted_at, trashed_by FROM documents WHERE id = ? AND user_id = ?")
    .get(id, userId) as DRow | undefined;

/** What is in the Papelera, newest first. */
export async function listTrash(user: User): Promise<TrashDTO> {
  requireLibrary(user);
  await purgeExpired(user, { force: true });
  const auto = autoEmptyOn(user);
  const expires = (t: number) => (auto ? t + TRASH_DAYS * DAY : null);
  const folders = db()
    .prepare("SELECT id, name, parent_id, deleted_at FROM folders WHERE user_id = ? AND deleted_at IS NOT NULL AND trashed_by IS NULL")
    .all(user.id) as { id: string; name: string; parent_id: string | null; deleted_at: number }[];
  const docs = db()
    .prepare("SELECT id, folder_id, title, ext, deleted_at FROM documents WHERE user_id = ? AND deleted_at IS NOT NULL AND trashed_by IS NULL")
    .all(user.id) as { id: string; folder_id: string; title: string; ext: string; deleted_at: number }[];
  const items: TrashItemDTO[] = [
    ...folders.map((f): TrashItemDTO => {
      const inside = folderTree(user.id, f.id, true);
      const marks = inside.map(() => "?").join(",");
      const documents = (db().prepare(`SELECT COUNT(*) AS n FROM documents WHERE folder_id IN (${marks}) AND trashed_by = ?`).get(...inside, f.id) as { n: number }).n;
      return {
        kind: "folder",
        id: f.id,
        name: f.name,
        place: f.parent_id ? folderPathName(user.id, f.parent_id) : null,
        deletedAt: f.deleted_at,
        expiresAt: expires(f.deleted_at),
        documents,
        folders: inside.length - 1,
      };
    }),
    ...docs.map(
      (d): TrashItemDTO => ({
        kind: "document",
        id: d.id,
        name: d.title,
        ext: d.ext,
        place: folderPathName(user.id, d.folder_id),
        deletedAt: d.deleted_at,
        expiresAt: expires(d.deleted_at),
      }),
    ),
  ].sort((a, b) => b.deletedAt - a.deletedAt);
  return { items, autoEmpty: auto, days: TRASH_DAYS };
}

// ---------- restaurar ----------

/** Brings a folder back with what went with it. Returns the names of the folders that came back. */
async function restoreFolderRoot(user: User, rootId: string, brought: string[], depth = 0): Promise<void> {
  const root = folderRow(user.id, rootId);
  if (!root || root.deleted_at === null) return;
  // Somewhere to go back to first: the folder above, if it is in the Papelera too.
  if (root.parent_id && depth < 12) await ensureAlive(user, root.parent_id, brought, depth + 1);
  const ws = await ensureWorkspace(user);
  await ws.storage.untrash(root.remote_id).catch((e) => {
    if (!(e instanceof HttpError && e.status === 404)) throw e;
  });
  const folders = db().prepare("SELECT id, cover_remote_id FROM folders WHERE user_id = ? AND trashed_by = ?").all(user.id, rootId) as { id: string; cover_remote_id: string | null }[];
  const docs = db().prepare("SELECT id, cover_remote_id FROM documents WHERE user_id = ? AND trashed_by = ?").all(user.id, rootId) as { id: string; cover_remote_id: string | null }[];
  transaction(() => {
    db().prepare("UPDATE folders SET deleted_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ?").run(now(), rootId);
    db().prepare("UPDATE folders SET deleted_at = NULL, trashed_by = NULL WHERE user_id = ? AND trashed_by = ?").run(user.id, rootId);
    db().prepare("UPDATE documents SET deleted_at = NULL, trashed_by = NULL WHERE user_id = ? AND trashed_by = ?").run(user.id, rootId);
  });
  const covers = [root.cover_remote_id, ...folders.map((f) => f.cover_remote_id), ...docs.map((d) => d.cover_remote_id)].filter((c): c is string => !!c);
  await Promise.all(covers.map((c) => ws.storage.untrash(c).catch(() => undefined)));
  brought.push(root.name);
  followFolder(user, rootId, "restore", docs.map((d) => d.id));
}

/** The folder exists again (out of the Papelera, with the folders above it). */
async function ensureAlive(user: User, folderId: string, brought: string[], depth = 0) {
  const f = folderRow(user.id, folderId);
  if (!f) throw notFound("La carpeta donde estaba ya no existe");
  if (f.deleted_at === null) return;
  await restoreFolderRoot(user, f.trashed_by ?? f.id, brought, depth);
}

export interface RestoreResult {
  /** Where it went back to. */
  folderId: string | null;
  /** Folders that had to come back too (they were in the Papelera). */
  alsoRestored: string[];
}

/** Restaurar: back where it was. */
export async function restoreTrash(user: User, kind: unknown, id: unknown): Promise<RestoreResult> {
  requireLibrary(user);
  if (typeof id !== "string") throw badRequest("Falta qué restaurar");
  const brought: string[] = [];
  if (kind === "folder") {
    const f = folderRow(user.id, id);
    if (!f || f.deleted_at === null) throw notFound("Eso ya no está en la papelera");
    await restoreFolderRoot(user, f.trashed_by ?? f.id, brought);
    publishSoonIfAny(user.id);
    // The folder itself is the last one brought back (unless it went with another one).
    return { folderId: f.id, alsoRestored: f.trashed_by ? brought : brought.slice(0, -1) };
  }
  if (kind !== "document") throw badRequest("Tipo inválido");
  const d = docRow(user.id, id);
  if (!d || d.deleted_at === null) throw notFound("Eso ya no está en la papelera");
  if (d.trashed_by) {
    await restoreFolderRoot(user, d.trashed_by, brought);
    publishSoonIfAny(user.id);
    return { folderId: d.folder_id, alsoRestored: brought };
  }
  await ensureAlive(user, d.folder_id, brought);
  const ws = await ensureWorkspace(user);
  const missing = (e: unknown) => {
    if (e instanceof HttpError && e.status === 404) throw new HttpError(410, "gone", "El archivo ya no está guardado: no se puede restaurar.");
    throw e;
  };
  if (driveOnly(d)) await driveStorage(user.id).untrash(d.drive_id!).catch(missing);
  else await ws.storage.untrash(d.remote_id).catch(missing);
  if (d.cover_remote_id) await ws.storage.untrash(d.cover_remote_id).catch(() => undefined);
  db().prepare("UPDATE documents SET deleted_at = NULL, trashed_by = NULL, updated_at = ? WHERE id = ?").run(now(), d.id);
  db().prepare("UPDATE folders SET updated_at = ? WHERE id = ?").run(now(), d.folder_id);
  followDocument(user, d.id, "restore");
  return { folderId: d.folder_id, alsoRestored: brought };
}

// ---------- eliminar para siempre ----------

/** Erases documents (content, history, cover) and their rows. */
async function eraseDocs(user: User, ids: string[]) {
  if (!ids.length) return;
  const ws = await ensureWorkspace(user);
  for (const id of ids) {
    const d = docRow(user.id, id);
    if (!d) continue;
    // A document kept only in Drive is in Drive's own trash: Drive empties it (it is the person's Drive).
    if (!driveOnly(d) && d.remote_id) await ws.storage.remove(d.remote_id);
    if (d.cover_remote_id) await ws.storage.remove(d.cover_remote_id).catch(() => undefined);
    await pcForgetTrash(user, "document", id);
    db().prepare("DELETE FROM documents WHERE id = ?").run(id);
  }
  // Favoritos forgets them.
  const raw = getPreference(user, "profile.showcase");
  if (raw) {
    try {
      const list = (JSON.parse(raw) as unknown[]).filter((x) => typeof x === "string" && !ids.includes(x));
      setPreference(user, "profile.showcase", JSON.stringify(list));
    } catch {
      /* not a list: leave it */
    }
  }
}

/** Erases a folder with everything inside it (whatever is inside goes too, even what was deleted on its own). */
async function eraseFolder(user: User, rootId: string) {
  const tree = folderTree(user.id, rootId, true);
  const marks = tree.map(() => "?").join(",");
  const docs = db().prepare(`SELECT id FROM documents WHERE user_id = ? AND folder_id IN (${marks})`).all(user.id, ...tree) as { id: string }[];
  await eraseDocs(
    user,
    docs.map((d) => d.id),
  );
  const ws = await ensureWorkspace(user);
  for (const id of [...tree].reverse()) {
    const f = folderRow(user.id, id);
    if (!f) continue;
    if (f.cover_remote_id) await ws.storage.remove(f.cover_remote_id).catch(() => undefined);
    await ws.storage.remove(f.remote_id).catch(() => undefined);
    await pcForgetTrash(user, "folder", id);
    db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = ?").run(user.id, `sort.docs.${id}`);
    db().prepare("DELETE FROM folders WHERE id = ?").run(id);
  }
}

/** Eliminar para siempre: one thing of the Papelera. */
export async function purgeTrash(user: User, kind: unknown, id: unknown): Promise<void> {
  requireLibrary(user);
  if (typeof id !== "string") throw badRequest("Falta qué eliminar");
  if (kind === "folder") {
    const f = folderRow(user.id, id);
    if (!f || f.deleted_at === null) throw notFound("Eso ya no está en la papelera");
    await eraseFolder(user, f.trashed_by ?? f.id);
    return;
  }
  if (kind !== "document") throw badRequest("Tipo inválido");
  const d = docRow(user.id, id);
  if (!d || d.deleted_at === null) throw notFound("Eso ya no está en la papelera");
  if (d.trashed_by) await eraseFolder(user, d.trashed_by);
  else await eraseDocs(user, [d.id]);
}

/** Vaciar papelera: everything in it, for good. */
export async function emptyTrash(user: User, olderThan?: number): Promise<number> {
  requireLibrary(user);
  const cut = olderThan ?? Number.MAX_SAFE_INTEGER;
  const folders = db().prepare("SELECT id FROM folders WHERE user_id = ? AND deleted_at IS NOT NULL AND trashed_by IS NULL AND deleted_at < ?").all(user.id, cut) as { id: string }[];
  let n = 0;
  for (const f of folders) {
    if (folderRow(user.id, f.id)) {
      await eraseFolder(user, f.id);
      n++;
    }
  }
  const docs = db().prepare("SELECT id FROM documents WHERE user_id = ? AND deleted_at IS NOT NULL AND trashed_by IS NULL AND deleted_at < ?").all(user.id, cut) as { id: string }[];
  await eraseDocs(
    user,
    docs.map((d) => d.id),
  );
  return n + docs.length;
}

const lastCheck = new Map<string, number>();

/** «Vaciar sola»: what has been in the Papelera more than 7 days goes (looked at most every 10 minutes). */
export async function purgeExpired(user: User, opts: { force?: boolean; clock?: number } = {}): Promise<number> {
  if (keepsOnDevice(user.id) || !autoEmptyOn(user)) return 0;
  const t = opts.clock ?? Date.now();
  if (!opts.force && t - (lastCheck.get(user.id) ?? 0) < 10 * 60 * 1000) return 0;
  lastCheck.set(user.id, t);
  return emptyTrash(user, t - TRASH_DAYS * DAY);
}
