import type { Bytes, DeviceStore, ProfileView } from "./store";

/**
 * Keeps the profile's copies in step with the person's own folder, for someone who keeps their
 * documents on their computer: the server shows only what they chose to show (documents in
 * Favoritos and the documents of the folders shown on the profile), so this sends a copy of each
 * one, a new copy every time it changes, its cover, and withdraws whatever stops being shown.
 * Nothing else leaves the computer.
 *
 * The server's side is /api/publish (src/server/published.ts).
 */

interface ServerState {
  folders: { id: string; name: string; onProfile: boolean }[];
  documents: { id: string; folderId: string; title: string; ext: string; version: number }[];
  showcase: string[];
}

export class PublishError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Wanted {
  /** The folders to show on the profile (default: the ones shown now). */
  folders?: string[];
  /** The documents in Favoritos (default: the ones there now). */
  showcase?: string[];
  /** Also withdraw what is no longer shown (false: only add, before the server is told). */
  withdraw?: boolean;
}

export class Publisher {
  private running: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waiting: { resolve: () => void }[] = [];

  constructor(
    private readonly store: DeviceStore,
    private readonly base: string,
    private readonly fetcher: typeof fetch = (...a) => fetch(...a),
  ) {}

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetcher(new URL(path, this.base).toString(), { credentials: "same-origin", ...init });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new PublishError(res.status, data.error ?? "error", data.message ?? `Error ${res.status} al actualizar tu perfil`);
    }
    return res;
  }

  /** One update at a time, in order. */
  sync(wanted: Wanted = {}): Promise<void> {
    const run = this.running.catch(() => undefined).then(() => this.reconcile(wanted));
    this.running = run.catch(() => undefined);
    return run;
  }

  /**
   * An update a little later (changes come in bursts: autosave, renames): one run for all of them.
   * Resolves when that run is done; it never fails (a problem is tried again on the next change).
   */
  schedule(delayMs = 3000): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    const done = new Promise<void>((resolve) => this.waiting.push({ resolve }));
    this.timer = setTimeout(() => {
      this.timer = null;
      const waiting = this.waiting.splice(0);
      this.sync({ withdraw: true })
        .catch((e) => console.warn("[mi-espacio] No se pudo actualizar el perfil:", e))
        .finally(() => waiting.forEach((w) => w.resolve()));
    }, delayMs);
    return done;
  }

  private async reconcile(wanted: Wanted): Promise<void> {
    const state = (await (await this.call("/api/publish")).json()) as ServerState;
    const view: ProfileView = await this.store.profileView();
    const showcase = new Set(wanted.showcase ?? state.showcase);
    const onProfile = new Set(wanted.folders ?? state.folders.filter((f) => f.onProfile).map((f) => f.id));
    const withdraw = wanted.withdraw ?? true;

    const docsToShow = view.docs.filter((d) => d.editable && (showcase.has(d.id) || onProfile.has(d.folderId)));
    const foldersNeeded = new Set<string>([...view.folders.filter((f) => onProfile.has(f.id)).map((f) => f.id), ...docsToShow.map((d) => d.folderId)]);
    const serverFolders = new Map(state.folders.map((f) => [f.id, f]));
    const serverDocs = new Map(state.documents.map((d) => [d.id, d]));

    // Folders first: a document's copy goes inside its folder.
    for (const f of view.folders) {
      if (!foldersNeeded.has(f.id)) continue;
      const shown = serverFolders.get(f.id);
      let publishedCover = f.publishedCover;
      if (!shown || shown.name !== f.name) {
        await this.call(`/api/publish/folders/${encodeURIComponent(f.id)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: f.name, sort: f.sort }),
        });
        if (!shown) publishedCover = null;
      }
      if (f.coverAt !== publishedCover) {
        await this.sendCover("folder", f.id, f.coverAt);
        await this.store.markPublished("folder", f.id, { cover: f.coverAt });
      } else if (publishedCover !== f.publishedCover) {
        await this.store.markPublished("folder", f.id, { cover: publishedCover });
      }
    }

    for (const d of docsToShow) {
      const shown = serverDocs.get(d.id);
      let publishedCover = d.publishedCover;
      const stale = !shown || shown.folderId !== d.folderId || shown.title !== d.title || shown.ext !== d.ext || d.publishedVersion !== d.version;
      if (stale) {
        const { bytes } = await this.store.readContent(d.id);
        const qs = new URLSearchParams({ folderId: d.folderId, fileName: `${d.title}.${d.ext}` });
        await this.call(`/api/publish/documents/${encodeURIComponent(d.id)}?${qs}`, {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: bytes,
        });
        // A copy shown again starts without a cover on the server.
        if (!shown) publishedCover = null;
        await this.store.markPublished("document", d.id, { version: d.version, cover: publishedCover });
      }
      if (d.coverAt !== publishedCover) {
        await this.sendCover("document", d.id, d.coverAt);
        await this.store.markPublished("document", d.id, { cover: d.coverAt });
      }
    }

    if (!withdraw) return;
    const showing = new Set(docsToShow.map((d) => d.id));
    const local = new Map(view.docs.map((d) => [d.id, d]));
    for (const d of state.documents) {
      if (showing.has(d.id)) continue;
      await this.call(`/api/publish/documents/${encodeURIComponent(d.id)}`, { method: "DELETE" });
      if (local.has(d.id)) await this.store.markPublished("document", d.id, { version: null, cover: null });
    }
    const localFolders = new Set(view.folders.map((f) => f.id));
    for (const f of state.folders) {
      if (foldersNeeded.has(f.id)) continue;
      await this.call(`/api/publish/folders/${encodeURIComponent(f.id)}`, { method: "DELETE" });
      if (localFolders.has(f.id)) await this.store.markPublished("folder", f.id, { cover: null });
    }
  }

  private async sendCover(kind: "folder" | "document", id: string, coverAt: number | null): Promise<void> {
    const path = `/api/publish/${kind === "folder" ? "folders" : "documents"}/${encodeURIComponent(id)}/cover`;
    if (coverAt === null) {
      await this.call(path, { method: "DELETE" });
      return;
    }
    let cover: { bytes: Bytes; mime: string };
    try {
      cover = await this.store.coverContent(kind, id);
    } catch {
      await this.call(path, { method: "DELETE" });
      return;
    }
    await this.call(path, { method: "PUT", headers: { "Content-Type": cover.mime }, body: cover.bytes });
  }
}
