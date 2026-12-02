/**
 * Video as the banner or the background: what counts as one, the answers by parts (Range) that let
 * it loop and seek, and the tope on the copies of other people's files kept on this PC.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";
import { bytesResponse } from "../../src/server/http";
import { trimCloudCache } from "../../src/server/cloud/files";
import { isProfileVideo, looksLikeVideo } from "../../src/shared/limits";

const MP4 = Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]);
const WEBM = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81]);

test("only mp4 and webm are videos, and the bytes have to look like one", () => {
  assert.equal(isProfileVideo("video/mp4"), true);
  assert.equal(isProfileVideo("video/webm"), true);
  for (const other of ["video/quicktime", "video/x-matroska", "image/gif", "", null, undefined]) assert.equal(isProfileVideo(other), false, String(other));
  assert.equal(looksLikeVideo(MP4, "video/mp4"), true);
  assert.equal(looksLikeVideo(WEBM, "video/webm"), true);
  assert.equal(looksLikeVideo(MP4, "video/webm"), false, "an mp4 is not a webm");
  assert.equal(looksLikeVideo(new Uint8Array(40).fill(7), "video/mp4"), false);
  assert.equal(looksLikeVideo(new Uint8Array(4), "video/mp4"), false, "too short");
});

const ask = (range?: string) => new Request("http://localhost/x", { headers: range ? { Range: range } : {} }) as unknown as NextRequest;
const bytes = Buffer.from(Array.from({ length: 100 }, (_, i) => i));
const headers = { "Content-Type": "video/mp4" };

test("a file is answered whole or by parts, as Range asks", async () => {
  const whole = bytesResponse(ask(), bytes, headers);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  assert.equal(whole.headers.get("content-length"), "100");
  assert.equal((await whole.arrayBuffer()).byteLength, 100);

  const part = bytesResponse(ask("bytes=10-19"), bytes, headers);
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 10-19/100");
  assert.equal(part.headers.get("content-length"), "10");
  assert.deepEqual([...new Uint8Array(await part.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

  const open = bytesResponse(ask("bytes=95-"), bytes, headers);
  assert.equal(open.headers.get("content-range"), "bytes 95-99/100");

  const tail = bytesResponse(ask("bytes=-4"), bytes, headers);
  assert.equal(tail.headers.get("content-range"), "bytes 96-99/100");

  const past = bytesResponse(ask("bytes=0-999"), bytes, headers);
  assert.equal(past.status, 206);
  assert.equal(past.headers.get("content-range"), "bytes 0-99/100", "an end past the file stops at its end");

  assert.equal(bytesResponse(ask("bytes=100-"), bytes, headers).status, 416, "starts after the end");
  assert.equal(bytesResponse(ask("bytes=50-10"), bytes, headers).status, 416, "backwards");
  assert.equal(bytesResponse(ask("bytes=abc"), bytes, headers).status, 200, "not a range: the whole file");
});

test("the copies of other people's files are kept up to a cap: the least recently used go first", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nube-"));
  try {
    const put = async (rel: string, size: number, ageMinutes: number) => {
      const file = path.join(dir, rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, Buffer.alloc(size));
      const when = new Date(Date.now() - ageMinutes * 60_000);
      await fs.utimes(file, when, when);
      return file;
    };
    const old = await put("u1/banner-aaaa.mp4", 400, 300);
    const mid = await put("u1/docs/d1-bbbb.docx", 400, 200);
    const recent = await put("u2/portadas/d-cccc.webp", 400, 5);
    // 1200 bytes with a cap of 1000: the oldest goes until it takes 80 % (800) or less.
    const removed = await trimCloudCache(1000, { dir, force: true });
    assert.equal(removed, 1);
    await assert.rejects(fs.stat(old));
    assert.ok(await fs.stat(mid));
    assert.ok(await fs.stat(recent));
    // Under the cap nothing is touched.
    assert.equal(await trimCloudCache(1000, { dir, force: true }), 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
