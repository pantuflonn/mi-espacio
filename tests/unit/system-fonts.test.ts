import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

type Name = [platform: number, nameId: number, text: string];

/** A `name` table with these records (Windows names in UTF-16BE, Mac names in Latin-1). */
function nameTable(names: Name[]): Buffer {
  const strings = names.map(([platform, , text]) => (platform === 3 ? Buffer.from(text, "utf16le").swap16() : Buffer.from(text, "latin1")));
  const head = Buffer.alloc(6 + 12 * names.length);
  head.writeUInt16BE(0, 0);
  head.writeUInt16BE(names.length, 2);
  head.writeUInt16BE(head.length, 4);
  let at = 0;
  names.forEach(([platform, nameId], i) => {
    const r = 6 + i * 12;
    head.writeUInt16BE(platform, r);
    head.writeUInt16BE(platform === 3 ? 1 : 0, r + 2);
    head.writeUInt16BE(platform === 3 ? 0x409 : 0, r + 4);
    head.writeUInt16BE(nameId, r + 6);
    head.writeUInt16BE(strings[i]!.length, r + 8);
    head.writeUInt16BE(at, r + 10);
    at += strings[i]!.length;
  });
  return Buffer.concat([head, ...strings]);
}

/** One font (an sfnt with a single table, `name`) placed at `base` in its file. */
function sfnt(names: Name[], base = 0): Buffer {
  const table = nameTable(names);
  const head = Buffer.alloc(28);
  head.writeUInt32BE(0x00010000, 0);
  head.writeUInt16BE(1, 4);
  head.write("name", 12, "latin1");
  head.writeUInt32BE(base + 28, 20);
  head.writeUInt32BE(table.length, 24);
  return Buffer.concat([head, table]);
}

test("the family names inside a font file", async () => {
  const { fontNames } = await import("../../src/server/system-fonts");
  const light = sfnt([
    [1, 1, "Calibri Light"],
    [3, 1, "Calibri Light"],
    [3, 16, "Calibri"],
    [3, 4, "Calibri Light"], // the full name is not a family
  ]);
  assert.deepEqual(fontNames(light), { family: ["Calibri Light"], typographic: ["Calibri"] });
  assert.deepEqual(fontNames(sfnt([[3, 1, "Ñandú Sans"]])).family, ["Ñandú Sans"], "UTF-16 names");
  assert.deepEqual(fontNames(Buffer.from("not a font at all")), { family: [], typographic: [] });
  assert.deepEqual(fontNames(Buffer.alloc(4)), { family: [], typographic: [] });
});

test("a font collection (.ttc) lists every face's family", async () => {
  const { fontNames } = await import("../../src/server/system-fonts");
  const header = Buffer.alloc(20);
  header.write("ttcf", 0, "latin1");
  header.writeUInt32BE(0x00010000, 4);
  header.writeUInt32BE(2, 8);
  const first = sfnt([[3, 1, "Cambria"]], 20);
  const second = sfnt([[3, 1, "Cambria Math"]], 20 + first.length);
  header.writeUInt32BE(20, 12);
  header.writeUInt32BE(20 + first.length, 16);
  assert.deepEqual(fontNames(Buffer.concat([header, first, second])).family, ["Cambria", "Cambria Math"]);
});

test("a broken font reads as no names, without throwing", async () => {
  const { fontNames } = await import("../../src/server/system-fonts");
  const bad = sfnt([[3, 1, "Arial"]]);
  bad.writeUInt32BE(0x7fffffff, 20); // the name table points past the end
  assert.deepEqual(fontNames(bad), { family: [], typographic: [] });
});

test("Office's fonts only fill in families Windows doesn't have", async () => {
  const { addMissingFamilies } = await import("../../src/server/system-fonts");
  const installed = new Map([["calibri", ["C:/Windows/Fonts/calibri.ttf"]]]);
  const office = new Map([
    ["calibri", ["C:/cloud/Calibri/1.ttf"]],
    ["aptos", ["C:/cloud/Aptos/1.ttf", "C:/cloud/Aptos/2.ttf"]],
  ]);
  const merged = addMissingFamilies(installed, office);
  assert.deepEqual(merged.get("calibri"), ["C:/Windows/Fonts/calibri.ttf"], "the installed font wins");
  assert.deepEqual(merged.get("aptos"), ["C:/cloud/Aptos/1.ttf", "C:/cloud/Aptos/2.ttf"], "Office's Aptos fills the gap");
});

test("font names from the browser are cleaned", async () => {
  const { cleanFamily } = await import("../../src/server/system-fonts");
  assert.equal(cleanFamily("  Aptos "), "Aptos");
  assert.equal(cleanFamily("Calibri;Arial"), "Calibri");
  assert.equal(cleanFamily(""), null);
  assert.equal(cleanFamily("..\\..\\Windows"), null);
  assert.equal(cleanFamily("a/b"), null);
  assert.equal(cleanFamily("x".repeat(101)), null);
  assert.equal(cleanFamily(42), null);
});
