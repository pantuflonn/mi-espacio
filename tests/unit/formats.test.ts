import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";

test("a new document is a valid DOCX package", async () => {
  const { blankDocx } = await import("../../src/server/docx-template");
  const files = unzipSync(new Uint8Array(blankDocx("Informe <final> & \"bueno\"")));
  for (const part of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "docProps/core.xml", "word/_rels/document.xml.rels"]) {
    assert.ok(files[part], `${part} present`);
  }
  assert.match(strFromU8(files["docProps/core.xml"]), /Informe &lt;final&gt; &amp; &quot;bueno&quot;/);
  assert.match(strFromU8(files["word/document.xml"]), /w:w="11906" w:h="16838"/, "A4");
  assert.match(strFromU8(files["word/styles.xml"]), /es-AR/);
});

test("file names and formats", async () => {
  const f = await import("../../src/server/formats");
  assert.deepEqual(f.splitName("Informe final.DOCX"), { title: "Informe final", ext: "docx" });
  assert.deepEqual(f.splitName("sin extension"), { title: "sin extension", ext: "" });
  assert.equal(f.cleanName("  a/b\\c\u0000d  "), "a b c d");
  assert.ok(f.EDITABLE.has("odt") && f.EDITABLE.has("rtf") && f.EDITABLE.has("txt"));
  assert.ok(!f.EDITABLE.has("pdf"), "WordCraft exports PDF but can't open it");
  assert.ok(!f.KEEPS_EVERYTHING.has("txt"));
});

test("e-mail: recipients validated, headers can't be injected, attachment encoded", async () => {
  const g = await import("../../src/server/google/gmail");
  assert.deepEqual(g.parseRecipients("a@x.com; b@y.org"), ["a@x.com", "b@y.org"]);
  assert.throws(() => g.parseRecipients("a@x.com\r\nBcc: spy@evil.com"));
  assert.throws(() => g.parseRecipients(""));
  const mime = g.buildMime({ to: ["a@x.com"], subject: "Hola\r\nBcc: spy@evil.com", text: "Cuerpo", fileName: "Informe ñ.docx", mime: "application/octet-stream", bytes: Buffer.from("PK") });
  assert.doesNotMatch(mime, /^Bcc:/m, "no injected header");
  assert.match(mime, /filename="=\?UTF-8\?B\?/);
  assert.match(mime, /\r\nUEs=\r\n/, "attachment in base64");
});

test("emptied documents are recognised (their previous version is then kept)", async () => {
  const { isEmptyDocument } = await import("../../src/server/formats");
  const { blankDocx } = await import("../../src/server/docx-template");
  const { zipSync, strToU8 } = await import("fflate");
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const docx = (body: string) => Buffer.from(zipSync({ "word/document.xml": strToU8(`<w:document ${W}><w:body>${body}</w:body></w:document>`) }));
  assert.equal(isEmptyDocument(blankDocx("x"), "docx"), true);
  assert.equal(isEmptyDocument(docx("<w:p><w:r><w:t>  </w:t></w:r></w:p>"), "docx"), true);
  assert.equal(isEmptyDocument(docx("<w:p><w:r><w:t>Hola</w:t></w:r></w:p>"), "docx"), false);
  assert.equal(isEmptyDocument(docx("<w:p><w:r><w:drawing/></w:r></w:p>"), "docx"), false, "a picture is content");
  assert.equal(isEmptyDocument(Buffer.from("  \n"), "txt"), true);
  assert.equal(isEmptyDocument(Buffer.from("texto"), "txt"), false);
  assert.equal(isEmptyDocument(Buffer.from("no es un zip"), "docx"), false, "unreadable files are not treated as empty");
});
