/** A file or folder in the storage backend (Google Drive, or the local development store). */
export interface RemoteFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  /** Content revision id (Drive's headRevisionId). Changes whenever the content changes. */
  revision: string | null;
  modifiedTime: number;
  parents: string[];
  appProperties: Record<string, string>;
  trashed: boolean;
}

export interface RemoteRevision {
  id: string;
  modifiedTime: number;
  size: number;
  keepForever: boolean;
}

export type AppProps = Record<string, string | null>;

/**
 * Everything the app needs from file storage. `DriveStorage` is the real backend; `LocalStorage`
 * implements the same contract on the local disk for development and tests (STORAGE_MODE=local).
 */
export interface StorageProvider {
  readonly kind: "drive" | "local";
  createFolder(name: string, parentId: string | null, props?: AppProps): Promise<RemoteFile>;
  createFile(name: string, mimeType: string, bytes: Buffer, parentId: string, props?: AppProps): Promise<RemoteFile>;
  updateContent(id: string, bytes: Buffer, mimeType: string, name?: string): Promise<RemoteFile>;
  getMeta(id: string): Promise<RemoteFile>;
  download(id: string): Promise<Buffer>;
  rename(id: string, name: string): Promise<void>;
  move(id: string, newParentId: string, oldParentId: string): Promise<void>;
  trash(id: string): Promise<void>;
  /** Takes it out of the trash (Miiseik's Papelera › Restaurar). */
  untrash(id: string): Promise<void>;
  /** Deletes it for good, with its history (Papelera › Eliminar para siempre). A missing one is no error. */
  remove(id: string): Promise<void>;
  setAppProperties(id: string, props: AppProps): Promise<void>;
  listChildren(parentId: string): Promise<RemoteFile[]>;
  findByAppProperty(key: string, value: string, folder: boolean): Promise<RemoteFile[]>;
  listRevisions(id: string): Promise<RemoteRevision[]>;
  downloadRevision(id: string, revisionId: string): Promise<Buffer>;
  keepRevision(id: string, revisionId: string): Promise<void>;
  /** Full-text search over the app's documents; null when the backend can't search contents. */
  searchContent(query: string): Promise<string[] | null>;
}

export const FOLDER_MIME = "application/vnd.google-apps.folder";
