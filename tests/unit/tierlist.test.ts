/**
 * 0.4.3 · Tierlists: the file format (a zip with tierlist.json and the pictures), how a broken or
 * edited file is repaired on reading, and the server side (a new tierlist, saving, refusing a
 * broken file or a change of format).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "miiseik-tierlist-"));
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MIISEIK_DOCUMENTOS = docsRoot;
delete process.env.MI_ESPACIO_ESCRITORIO;
delete process.env.SUPABASE_URL;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, unzipSync, zipSync } from "fflate";
import {
  MAX_ITEMS,
  TIER_COLORS,
  blankTierlistBytes,
  defaultTierlist,
  normalize,
  packTierlist,
  tierlistIsEmpty,
  unpackTierlist,
  type TierlistData,
} from "../../src/shared/tierlist";
import { docKind, isEmptyDocument, mimeFor } from "../../src/server/formats";

const PIC = new Uint8Array([1, 2, 3, 4, 5]);
const PIC2 = new Uint8Array([9, 9, 9]);

function sample(): { data: TierlistData; images: Record<string, Uint8Array> } {
  const data = defaultTierlist();
  data.items = {
    pikachu: { id: "pikachu", name: "Pikachu", image: "images/pikachu.webp" },
    texto: { id: "texto", name: "Solo texto", image: null },
    suelto: { id: "suelto", name: "", image: "images/suelto.png" },
  };
  data.rows[0].items = ["pikachu"];
  data.rows[2].items = ["texto"];
  data.pool = ["suelto"];
  return { data, images: { "images/pikachu.webp": PIC, "images/suelto.png": PIC2, "images/sobra.webp": PIC } };
}

test("a new tierlist: rows S, A, B, C, D with the usual colors, nothing in it", () => {
  const { data, images } = unpackTierlist(blankTierlistBytes());
  assert.deepEqual(
    data.rows.map((r) => [r.label, r.color, r.items.length]),
    [
      ["S", TIER_COLORS[0], 0],
      ["A", TIER_COLORS[1], 0],
      ["B", TIER_COLORS[2], 0],
      ["C", TIER_COLORS[3], 0],
      ["D", TIER_COLORS[4], 0],
    ],
  );
  assert.equal(data.size, "m");
  assert.equal(data.showNames, true);
  assert.deepEqual(images, {});
  assert.equal(tierlistIsEmpty(blankTierlistBytes()), true);
});

test("packing and reading back keeps rows, order, names and pictures; unused pictures are left out", () => {
  const file = sample();
  const bytes = packTierlist(file);
  const zip = unzipSync(bytes);
  assert.deepEqual(Object.keys(zip).sort(), ["images/pikachu.webp", "images/suelto.png", "tierlist.json"]);
  const back = unpackTierlist(bytes);
  assert.deepEqual(back.data.rows.map((r) => r.items), [["pikachu"], [], ["texto"], [], []]);
  assert.deepEqual(back.data.pool, ["suelto"]);
  assert.equal(back.data.items.pikachu.name, "Pikachu");
  assert.equal(back.data.items.texto.image, null);
  assert.deepEqual([...back.images["images/pikachu.webp"]], [...PIC]);
  assert.equal(tierlistIsEmpty(bytes), false);
});

test("a broken or edited file is repaired on reading", () => {
  const images = { "images/a.webp": PIC };
  const data = normalize(
    {
      rows: [
        { id: "r1", label: "S\u0007uper", color: "#ABCDEF", items: ["a", "a", "fantasma", "b"] },
        { id: "r1", label: "Repetida", color: "rojo", items: ["b"] },
        "basura",
      ],
      pool: ["a"],
      items: {
        a: { id: "a", name: "A", image: "images/a.webp" },
        b: { id: "b", name: "B", image: "images/no-esta.webp" },
        c: { id: "c", name: "", image: null },
        d: { id: "d", name: "Sin lugar", image: null },
        "../x": { id: "../x", name: "malo", image: null },
        e: { id: "e", name: "ruta", image: "../../etc/passwd" },
      },
      size: "xl",
    },
    images,
  );
  // Each item once, in the first place it appears; unknown ids dropped.
  assert.deepEqual(data.rows[0].items, ["a", "b"]);
  assert.deepEqual(data.rows[1].items, []);
  // A row id used twice gets a new one; a bad color becomes one of the palette; control characters go.
  assert.notEqual(data.rows[1].id, "r1");
  assert.equal(data.rows[0].color, "#abcdef");
  assert.ok(TIER_COLORS.includes(data.rows[1].color));
  assert.equal(data.rows[0].label, "S uper");
  assert.equal(data.rows.length, 3, "a row that isn't an object still becomes an (empty) row");
  // A missing picture leaves the name; an item with neither is dropped; a bad id or path too.
  assert.equal(data.items.b.image, null);
  assert.equal(data.items.c, undefined);
  assert.equal(data.items["../x"], undefined);
  assert.equal(data.items.e.image, null);
  // Items placed nowhere go to «Sin clasificar».
  assert.ok(data.pool.includes("d"));
  assert.ok(data.pool.includes("e"));
  assert.equal(data.size, "m");
});

test("limits: at most MAX_ITEMS items", () => {
  const items: Record<string, unknown> = {};
  for (let i = 0; i < MAX_ITEMS + 25; i++) items[`i${i}`] = { id: `i${i}`, name: `n${i}`, image: null };
  const data = normalize({ rows: [], pool: Object.keys(items), items }, {});
  assert.equal(Object.keys(data.items).length, MAX_ITEMS);
  assert.equal(data.pool.length, MAX_ITEMS);
});

test("what isn't a tierlist is refused with a clear message", () => {
  assert.throws(() => unpackTierlist(strToU8("hola")), /no es una tierlist/);
  assert.throws(() => unpackTierlist(zipSync({ "otra.json": strToU8("{}") })), /falta tierlist.json/);
  assert.throws(() => unpackTierlist(zipSync({ "tierlist.json": strToU8("{roto") })), /dañada/);
  assert.equal(tierlistIsEmpty(strToU8("hola")), false, "a broken file is not taken for an empty one");
});

test("formats: .tierlist is its own kind, kept like any document, and an emptied one keeps the version before", () => {
  assert.equal(docKind("tierlist"), "tierlist");
  assert.equal(docKind("docx"), "text");
  assert.equal(docKind("pdf"), "file");
  assert.equal(mimeFor("tierlist"), "application/vnd.miiseik.tierlist+zip");
  assert.equal(isEmptyDocument(Buffer.from(blankTierlistBytes()), "tierlist"), true);
  assert.equal(isEmptyDocument(Buffer.from(packTierlist(sample())), "tierlist"), false);
});

async function setup(email = "ana@example.com", username = "ana.t") {
  const { upsertUser } = await import("../../src/server/session");
  const { markProfileSetup } = await import("../../src/server/profile");
  const { setUsername } = await import("../../src/server/social");
  const u = upsertUser(email, "Ana", null);
  setUsername(u, username);
  markProfileSetup(u);
  return u;
}

test("server: a new tierlist, saved, read back, in the PC folder; broken files and format changes refused", async () => {
  const ana = await setup();
  const ws = await import("../../src/server/workspace");
  const folder = await ws.createFolder(ana, "Rankings");
  const tl = await ws.createBlankDocument(ana, folder.id, "Pokémon favoritos", "tierlist");
  assert.equal(tl.ext, "tierlist");
  assert.equal(tl.kind, "tierlist");
  assert.equal(tl.editable, false, "WordCraft doesn't open it");
  assert.equal(tl.fileName, "Pokémon favoritos.tierlist");
  const text = await ws.createBlankDocument(ana, folder.id, "Notas");
  assert.equal(text.ext, "docx");
  assert.equal(text.kind, "text");
  assert.equal(await ws.createBlankDocument(ana, folder.id, "Raro", "planilla").then((d) => d.ext), "docx", "an unknown kind is a text document");

  const first = await ws.documentContent(ana, tl.id);
  assert.equal(unpackTierlist(new Uint8Array(first.bytes)).data.rows.length, 5);

  const bytes = Buffer.from(packTierlist(sample()));
  const saved = await ws.saveContent(ana, tl.id, bytes, { baseVersion: tl.contentVersion, fileName: "Pokémon favoritos.tierlist", editorSession: "s1" });
  assert.equal(saved.contentVersion, tl.contentVersion + 1);
  assert.equal(saved.kind, "tierlist");
  const back = await ws.documentContent(ana, tl.id);
  assert.deepEqual(unpackTierlist(new Uint8Array(back.bytes)).data.rows[0].items, ["pikachu"]);

  await assert.rejects(ws.saveContent(ana, tl.id, Buffer.from("no soy un zip"), { baseVersion: saved.contentVersion }), (e: any) => e.status === 400);
  await assert.rejects(
    ws.saveContent(ana, tl.id, Buffer.from("texto"), { baseVersion: saved.contentVersion, fileName: "Pokémon favoritos.txt" }),
    (e: any) => e.status === 400,
    "a tierlist can't become another format",
  );
  await assert.rejects(ws.saveContent(ana, tl.id, bytes, { baseVersion: tl.contentVersion }), (e: any) => e.status === 409, "an old version is a conflict");
  await assert.rejects(ws.uploadDocument(ana, folder.id, "Trucha.tierlist", Buffer.from("PK nada")), (e: any) => e.status === 400);
  const uploaded = await ws.uploadDocument(ana, folder.id, "Copia.tierlist", bytes);
  assert.equal(uploaded.kind, "tierlist");

  const docs = ws.listDocuments(ana, folder.id, "manual");
  assert.deepEqual(docs.map((d) => [d.fileName, d.kind]).sort(), [
    ["Copia.tierlist", "tierlist"],
    ["Notas.docx", "text"],
    ["Pokémon favoritos.tierlist", "tierlist"],
    ["Raro.docx", "text"],
  ]);
});
