/**
 * A folder kept in memory that behaves like the browser's File System Access handles (the parts
 * DeviceStore uses), for testing the library kept on each person's PC without a browser. `touch`
 * and `writeOutside` change files as another program would.
 */
import type { DirHandleLike, FileHandleLike, FileLike, WritableLike } from "../src/client/device/store";

let tick = 1_700_000_000_000;
const nextTime = () => (tick += 1000);

function notFound(name: string) {
  return new DOMException(`${name} not found`, "NotFoundError");
}

class MemFile implements FileHandleLike {
  readonly kind = "file" as const;
  bytes = new Uint8Array();
  modified = nextTime();
  constructor(public name: string) {}
  async getFile(): Promise<FileLike> {
    const bytes = this.bytes.slice();
    return { size: bytes.length, lastModified: this.modified, arrayBuffer: async () => bytes.buffer };
  }
  async createWritable(): Promise<WritableLike> {
    const chunks: Uint8Array[] = [];
    return {
      write: async (data: Uint8Array) => void chunks.push(data.slice()),
      close: async () => {
        const total = chunks.reduce((n, c) => n + c.length, 0);
        const out = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.length;
        }
        this.bytes = out;
        this.modified = nextTime();
      },
    };
  }
}

export class MemFolder implements DirHandleLike {
  readonly kind = "directory" as const;
  readonly entries = new Map<string, MemFolder | MemFile>();
  constructor(public name = "raíz") {}

  /** Windows compares names without case. */
  private find(name: string): MemFolder | MemFile | undefined {
    for (const [k, v] of this.entries) if (k.toLowerCase() === name.toLowerCase()) return v;
    return undefined;
  }

  async getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirHandleLike> {
    const e = this.find(name);
    if (e instanceof MemFolder) return e;
    if (e) throw new DOMException("is a file", "TypeMismatchError");
    if (!opts?.create) throw notFound(name);
    const d = new MemFolder(name);
    this.entries.set(name, d);
    return d;
  }

  async getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileHandleLike> {
    const e = this.find(name);
    if (e instanceof MemFile) return e;
    if (e) throw new DOMException("is a folder", "TypeMismatchError");
    if (!opts?.create) throw notFound(name);
    const f = new MemFile(name);
    this.entries.set(name, f);
    return f;
  }

  async removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void> {
    for (const [k, v] of this.entries) {
      if (k.toLowerCase() !== name.toLowerCase()) continue;
      if (v instanceof MemFolder && v.entries.size && !opts?.recursive) throw new DOMException("not empty", "InvalidModificationError");
      this.entries.delete(k);
      return;
    }
    throw notFound(name);
  }

  async *values(): AsyncIterable<DirHandleLike | FileHandleLike> {
    for (const v of [...this.entries.values()]) yield v;
  }

  // ---------- for the tests ----------

  /** The folder or file at `a/b/c` (undefined if missing). */
  at(p: string): MemFolder | MemFile | undefined {
    let cur: MemFolder | MemFile | undefined = this;
    for (const part of p.split("/").filter(Boolean)) {
      if (!(cur instanceof MemFolder)) return undefined;
      cur = cur.find(part);
    }
    return cur;
  }

  names(p = ""): string[] {
    const d = p ? this.at(p) : this;
    return d instanceof MemFolder ? [...d.entries.keys()].sort() : [];
  }

  text(p: string): string {
    const f = this.at(p);
    if (!(f instanceof MemFile)) throw new Error(`no existe ${p}`);
    return new TextDecoder().decode(f.bytes);
  }

  /** Another program writes the file (creating folders and the file as needed). */
  writeOutside(p: string, content: string | Uint8Array): void {
    const parts = p.split("/").filter(Boolean);
    let dir: MemFolder = this;
    for (const part of parts.slice(0, -1)) {
      let next = dir.entries.get(part);
      if (!(next instanceof MemFolder)) {
        next = new MemFolder(part);
        dir.entries.set(part, next);
      }
      dir = next;
    }
    const name = parts[parts.length - 1];
    let f = dir.entries.get(name);
    if (!(f instanceof MemFile)) {
      f = new MemFile(name);
      dir.entries.set(name, f);
    }
    f.bytes = typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content);
    f.modified = nextTime();
  }

  /** Another program deletes it. */
  deleteOutside(p: string): void {
    const parts = p.split("/").filter(Boolean);
    const parent = this.at(parts.slice(0, -1).join("/"));
    if (parent instanceof MemFolder) parent.entries.delete(parts[parts.length - 1]);
  }
}
