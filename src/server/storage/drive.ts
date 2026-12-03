import { HttpError } from "../http";
import { FOLDER_MIME, type AppProps, type RemoteFile, type RemoteRevision, type StorageProvider } from "./types";

/**
 * Google Drive API v3 over plain HTTPS (no SDK), with the `drive.file` scope.
 * Files are stored as they are (DOCX stays DOCX): nothing is converted to Google Docs.
 */

const API = () => process.env.GOOGLE_API_BASE ?? "https://www.googleapis.com";
const FIELDS = "id,name,mimeType,size,headRevisionId,modifiedTime,parents,appProperties,trashed";
const SIMPLE_UPLOAD_LIMIT = 5 * 1024 * 1024;

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  headRevisionId?: string;
  modifiedTime?: string;
  parents?: string[];
  appProperties?: Record<string, string>;
  trashed?: boolean;
}

function toRemote(f: DriveFile): RemoteFile {
  return {
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    size: Number(f.size ?? 0),
    revision: f.headRevisionId ?? null,
    modifiedTime: f.modifiedTime ? Date.parse(f.modifiedTime) : 0,
    parents: f.parents ?? [],
    appProperties: f.appProperties ?? {},
    trashed: !!f.trashed,
  };
}

function quote(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

export class DriveStorage implements StorageProvider {
  readonly kind = "drive" as const;

  constructor(private readonly token: (force?: boolean) => Promise<string>) {}

  /** One Drive call: retries rate limits and server errors, maps failures to HTTP errors. */
  private async call(path: string, init: RequestInit = {}, expect: "json" | "bytes" | "none" | "response" = "json"): Promise<any> {
    let lastStatus = 0;
    let refreshed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const token = await this.token(lastStatus === 401);
      let res: Response;
      try {
        res = await fetch(`${API()}${path}`, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
      } catch {
        lastStatus = 0;
        await sleep(400 * 2 ** attempt);
        continue;
      }
      if (res.ok) {
        if (expect === "response") return res;
        if (expect === "bytes") return Buffer.from(await res.arrayBuffer());
        if (expect === "none") return undefined;
        return res.json();
      }
      lastStatus = res.status;
      const body = await res.text().catch(() => "");
      // An access token Google no longer accepts: get a fresh one and try once more.
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        attempt--;
        continue;
      }
      const reason = /"reason":\s*"([^"]+)"/.exec(body)?.[1] ?? "";
      const retryable = res.status === 429 || res.status >= 500 || (res.status === 403 && /rateLimit|userRateLimit|backendError/.test(reason));
      if (retryable && attempt < 3) {
        await sleep(500 * 2 ** attempt + Math.random() * 250);
        continue;
      }
      if (res.status === 401) throw new HttpError(401, "google_reauth", "Google pidió volver a iniciar sesión");
      if (res.status === 404) throw new HttpError(404, "remote_missing", "El archivo ya no está en Google Drive (¿se borró desde Drive?)");
      if (res.status === 403 && /storageQuotaExceeded/.test(reason)) throw new HttpError(507, "drive_full", "Tu Google Drive no tiene espacio libre");
      if (res.status === 403) throw new HttpError(403, "drive_forbidden", `Google Drive rechazó la operación (${reason || "permiso"})`);
      if (retryable) throw new HttpError(503, "drive_unavailable", "Google Drive no responde. Se reintentará.");
      throw new HttpError(502, "drive_error", `Error de Google Drive (${res.status} ${reason})`);
    }
    throw new HttpError(503, "drive_unreachable", lastStatus ? `Google Drive no responde (${lastStatus})` : "Sin conexión con Google Drive");
  }

  async createFolder(name: string, parentId: string | null, props: AppProps = {}): Promise<RemoteFile> {
    const body = { name, mimeType: FOLDER_MIME, parents: parentId ? [parentId] : undefined, appProperties: props };
    return toRemote(await this.call(`/drive/v3/files?fields=${FIELDS}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  }

  async createFile(name: string, mimeType: string, bytes: Buffer, parentId: string, props: AppProps = {}): Promise<RemoteFile> {
    const meta = { name, mimeType, parents: [parentId], appProperties: props };
    if (bytes.length <= SIMPLE_UPLOAD_LIMIT) {
      const boundary = `ws${Math.random().toString(36).slice(2)}`;
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
        bytes,
        Buffer.from(`\r\n--${boundary}--`),
      ]);
      return toRemote(
        await this.call(`/upload/drive/v3/files?uploadType=multipart&fields=${FIELDS}`, {
          method: "POST",
          headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
          body: new Uint8Array(body),
        }),
      );
    }
    return this.resumable("POST", `/upload/drive/v3/files?uploadType=resumable&fields=${FIELDS}`, meta, bytes, mimeType);
  }

  async updateContent(id: string, bytes: Buffer, mimeType: string, name?: string): Promise<RemoteFile> {
    if (bytes.length <= SIMPLE_UPLOAD_LIMIT && !name) {
      return toRemote(
        await this.call(`/upload/drive/v3/files/${id}?uploadType=media&fields=${FIELDS}`, { method: "PATCH", headers: { "Content-Type": mimeType }, body: new Uint8Array(bytes) }),
      );
    }
    return this.resumable("PATCH", `/upload/drive/v3/files/${id}?uploadType=resumable&fields=${FIELDS}`, name ? { name, mimeType } : { mimeType }, bytes, mimeType);
  }

  private async resumable(method: "POST" | "PATCH", path: string, meta: object, bytes: Buffer, mimeType: string): Promise<RemoteFile> {
    const start: Response = await this.call(
      path,
      {
        method,
        headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": mimeType, "X-Upload-Content-Length": String(bytes.length) },
        body: JSON.stringify(meta),
      },
      "response",
    );
    const location = start.headers.get("location");
    if (!location) throw new HttpError(502, "drive_error", "Google Drive no devolvió la sesión de subida");
    const token = await this.token();
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(location, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": mimeType }, body: new Uint8Array(bytes) }).catch(() => null);
      if (res?.ok) return toRemote((await res.json()) as DriveFile);
      if (res && res.status < 500) throw new HttpError(502, "drive_error", `La subida a Google Drive falló (${res.status})`);
      await sleep(800 * 2 ** attempt);
    }
    throw new HttpError(503, "drive_unavailable", "La subida a Google Drive no terminó. Se reintentará.");
  }

  async getMeta(id: string): Promise<RemoteFile> {
    return toRemote(await this.call(`/drive/v3/files/${id}?fields=${FIELDS}`));
  }

  download(id: string): Promise<Buffer> {
    return this.call(`/drive/v3/files/${id}?alt=media`, {}, "bytes");
  }

  async rename(id: string, name: string): Promise<void> {
    await this.call(`/drive/v3/files/${id}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
  }

  async move(id: string, newParentId: string, oldParentId: string): Promise<void> {
    const q = new URLSearchParams({ addParents: newParentId, removeParents: oldParentId, fields: "id" });
    await this.call(`/drive/v3/files/${id}?${q}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: "{}" });
  }

  async trash(id: string): Promise<void> {
    await this.call(`/drive/v3/files/${id}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: true }) });
  }

  async untrash(id: string): Promise<void> {
    await this.call(`/drive/v3/files/${id}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ trashed: false }) });
  }

  async remove(id: string): Promise<void> {
    try {
      await this.call(`/drive/v3/files/${id}`, { method: "DELETE" }, "none");
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
    }
  }

  async setAppProperties(id: string, props: AppProps): Promise<void> {
    await this.call(`/drive/v3/files/${id}?fields=id`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ appProperties: props }) });
  }

  private async list(q: string): Promise<RemoteFile[]> {
    const out: RemoteFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q, fields: `nextPageToken,files(${FIELDS})`, pageSize: "1000", spaces: "drive" });
      if (pageToken) params.set("pageToken", pageToken);
      const data = await this.call(`/drive/v3/files?${params}`);
      out.push(...(data.files as DriveFile[]).map(toRemote));
      pageToken = data.nextPageToken;
    } while (pageToken);
    return out;
  }

  listChildren(parentId: string): Promise<RemoteFile[]> {
    return this.list(`${quote(parentId)} in parents and trashed = false`);
  }

  findByAppProperty(key: string, value: string, folder: boolean): Promise<RemoteFile[]> {
    return this.list(
      `appProperties has { key=${quote(key)} and value=${quote(value)} } and trashed = false and mimeType ${folder ? "=" : "!="} ${quote(FOLDER_MIME)}`,
    );
  }

  async listRevisions(id: string): Promise<RemoteRevision[]> {
    const data = await this.call(`/drive/v3/files/${id}/revisions?fields=revisions(id,modifiedTime,size,keepForever)&pageSize=200`);
    return ((data.revisions ?? []) as { id: string; modifiedTime: string; size?: string; keepForever?: boolean }[]).map((r) => ({
      id: r.id,
      modifiedTime: Date.parse(r.modifiedTime),
      size: Number(r.size ?? 0),
      keepForever: !!r.keepForever,
    }));
  }

  downloadRevision(id: string, revisionId: string): Promise<Buffer> {
    return this.call(`/drive/v3/files/${id}/revisions/${encodeURIComponent(revisionId)}?alt=media`, {}, "bytes");
  }

  async keepRevision(id: string, revisionId: string): Promise<void> {
    await this.call(`/drive/v3/files/${id}/revisions/${encodeURIComponent(revisionId)}?fields=id`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keepForever: true }),
    });
  }

  async searchContent(query: string): Promise<string[]> {
    const files = await this.list(
      `fullText contains ${quote(query)} and trashed = false and appProperties has { key='wsRole' and value='document' }`,
    );
    return files.map((f) => f.id);
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
