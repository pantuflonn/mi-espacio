/**
 * The local store on Windows: a file another program has open for a moment (antivirus, indexer)
 * makes renaming over it fail with EPERM. Saving must wait and try again, not fail.
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { LocalStorage } from "../../src/server/storage/local";

function busyError(code: string) {
  return Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
}

test("a save whose rename finds the file busy (EPERM, EBUSY) is retried and succeeds", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mi-espacio-local-"));
  const store = new LocalStorage(dir);
  const file = await store.createFile("informe.docx", "application/octet-stream", Buffer.from("v1"), "root");

  const realRename = fs.rename;
  let failures = 0;
  (fs as { rename: typeof fs.rename }).rename = async (from, to) => {
    if (failures < 3) {
      failures++;
      throw busyError(failures % 2 ? "EPERM" : "EBUSY");
    }
    return realRename(from, to);
  };
  try {
    const updated = await store.updateContent(file.id, Buffer.from("v2"), "application/octet-stream");
    assert.equal(failures, 3, "the busy renames happened");
    assert.equal((await store.download(updated.id)).toString(), "v2");
    assert.equal((await store.listRevisions(updated.id)).length, 2);
  } finally {
    (fs as { rename: typeof fs.rename }).rename = realRename;
  }
  const leftovers = (await fs.readdir(dir)).filter((n) => n.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "no temporary files left");
});

test("when the file stays busy the save fails as a retryable error and leaves no temporary file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mi-espacio-local-"));
  const store = new LocalStorage(dir);
  const file = await store.createFile("notas.txt", "text/plain", Buffer.from("uno"), "root");

  const realRename = fs.rename;
  (fs as { rename: typeof fs.rename }).rename = async () => {
    throw busyError("EPERM");
  };
  try {
    await assert.rejects(store.updateContent(file.id, Buffer.from("dos"), "text/plain"), (e: NodeJS.ErrnoException) => e.code === "EPERM");
  } finally {
    (fs as { rename: typeof fs.rename }).rename = realRename;
  }
  assert.equal((await store.download(file.id)).toString(), "uno", "the previous content is intact");
  const leftovers = (await fs.readdir(dir)).filter((n) => n.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "no temporary files left");
});
