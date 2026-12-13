import { mathjax } from "mathjax-full/js/mathjax.js";
import { TeX } from "mathjax-full/js/input/tex.js";
import { SVG } from "mathjax-full/js/output/svg.js";
import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js";
import { AllPackages } from "mathjax-full/js/input/tex/AllPackages.js";

/**
 * Equations for the pizarra (0.4.9): LaTeX → an SVG picture, with MathJax (Apache-2.0). Loaded only
 * when the «Ecuación» window opens (PizarraEditor imports this file on demand).
 *
 * The SVG draws every glyph as a path (no fonts needed), in one color, so Excalidraw can show it
 * as a picture and turn it light in the dark theme like the rest of the drawing.
 */

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
// Without the packages that load more code (they would ask the network) or do nothing here.
const packages = AllPackages.filter((p) => !["autoload", "require", "setoptions", "colortbl"].includes(p));
const doc = mathjax.document("", {
  InputJax: new TeX({ packages, formatError: (_jax: unknown, err: { message: string }) => { throw new Error(err.message); } }),
  OutputJax: new SVG({ fontCache: "none" }),
});

export interface RenderedEquation {
  /** A data: URL of the SVG, ready for Excalidraw. */
  dataURL: string;
  width: number;
  height: number;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The equation as a picture. `fontSize` is the size of its letters in pixels; `color` a #rrggbb.
 * Throws with MathJax's message (in English) when the LaTeX is wrong.
 */
export function renderEquation(latex: string, opts: { fontSize: number; color: string; display?: boolean }): RenderedEquation {
  const source = latex.trim();
  if (!source) throw new Error("Escribí la ecuación");
  const node = doc.convert(source, { display: opts.display ?? true, em: opts.fontSize, ex: opts.fontSize / 2, containerWidth: 1600 });
  let svg = adaptor.innerHTML(node);
  const error = /data-mjx-error="([^"]*)"/.exec(svg);
  if (error) throw new Error(error[1]);
  // MathJax measures in ex: turned into pixels (one ex = half the letter size).
  const ex = opts.fontSize / 2;
  const w = Number(/\swidth="([\d.]+)ex"/.exec(svg)?.[1] ?? "0") * ex;
  const h = Number(/\sheight="([\d.]+)ex"/.exec(svg)?.[1] ?? "0") * ex;
  if (!(w > 0 && h > 0)) throw new Error("No se pudo dibujar la ecuación");
  const pad = Math.round(opts.fontSize * 0.25);
  const width = Math.ceil(w + pad * 2);
  const height = Math.ceil(h + pad * 2);
  svg = svg
    .replace(/\swidth="[\d.]+ex"/, ` width="${w.toFixed(2)}"`)
    .replace(/\sheight="[\d.]+ex"/, ` height="${h.toFixed(2)}"`)
    .replace(/\sstyle="[^"]*"/, "")
    .replace(/currentColor/g, opts.color);
  // A little room around it, so the selection box doesn't touch the letters.
  const framed = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><g transform="translate(${pad} ${pad})">${svg}</g></svg>`;
  return { dataURL: `data:image/svg+xml;base64,${toBase64(framed)}`, width, height };
}
