"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal } from "../components/Modal";
import { errorMessage } from "../api";
import type { RenderedEquation } from "./math";

/**
 * «Ecuación» in the pizarra (0.4.9): the equation is written in LaTeX, with buttons for what isn't
 * on the keyboard (fractions, roots, powers, integrals, Greek letters, ≤, ≠…) and a live preview.
 * It goes on the board as a picture that keeps its LaTeX, so it can be opened here again.
 */

export interface EquationValue {
  latex: string;
  size: "s" | "m" | "l";
}

const FONT: Record<EquationValue["size"], number> = { s: 20, m: 30, l: 44 };

/** Buttons: what they show, and the LaTeX they put where the cursor is (`|` marks where it stays). */
const GROUPS: { title: string; keys: { label: string; tex: string; hint: string }[] }[] = [
  {
    title: "Estructuras",
    keys: [
      { label: "a⁄b", tex: "\\frac{|}{}", hint: "Fracción" },
      { label: "x²", tex: "^{|}", hint: "Potencia" },
      { label: "xᵢ", tex: "_{|}", hint: "Subíndice" },
      { label: "√", tex: "\\sqrt{|}", hint: "Raíz cuadrada" },
      { label: "ⁿ√", tex: "\\sqrt[|]{}", hint: "Raíz enésima" },
      { label: "( )", tex: "\\left( | \\right)", hint: "Paréntesis que se agrandan" },
      { label: "|x|", tex: "\\left| | \\right|", hint: "Valor absoluto" },
      { label: "∑", tex: "\\sum_{i=1}^{n} |", hint: "Sumatoria" },
      { label: "∫", tex: "\\int_{a}^{b} | \\,dx", hint: "Integral" },
      { label: "lím", tex: "\\lim_{x \\to |}", hint: "Límite" },
      { label: "[ ]", tex: "\\begin{pmatrix} | & b \\\\ c & d \\end{pmatrix}", hint: "Matriz 2×2" },
      { label: "{", tex: "\\begin{cases} | \\\\  \\end{cases}", hint: "Sistema de ecuaciones" },
      { label: "x̄", tex: "\\overline{|}", hint: "Barra arriba" },
      { label: "→v", tex: "\\vec{|}", hint: "Vector" },
    ],
  },
  {
    title: "Símbolos",
    keys: [
      { label: "±", tex: "\\pm |", hint: "Más o menos" },
      { label: "×", tex: "\\times |", hint: "Por" },
      { label: "÷", tex: "\\div |", hint: "Dividido" },
      { label: "·", tex: "\\cdot |", hint: "Punto (producto)" },
      { label: "≠", tex: "\\neq |", hint: "Distinto" },
      { label: "≈", tex: "\\approx |", hint: "Aproximado" },
      { label: "≤", tex: "\\leq |", hint: "Menor o igual" },
      { label: "≥", tex: "\\geq |", hint: "Mayor o igual" },
      { label: "∞", tex: "\\infty |", hint: "Infinito" },
      { label: "°", tex: "^{\\circ} |", hint: "Grados" },
      { label: "→", tex: "\\to |", hint: "Tiende a / flecha" },
      { label: "⇒", tex: "\\Rightarrow |", hint: "Implica" },
      { label: "∈", tex: "\\in |", hint: "Pertenece" },
      { label: "∂", tex: "\\partial |", hint: "Derivada parcial" },
      { label: "Δ", tex: "\\Delta |", hint: "Delta" },
      { label: "π", tex: "\\pi |", hint: "Pi" },
      { label: "α", tex: "\\alpha |", hint: "Alfa" },
      { label: "β", tex: "\\beta |", hint: "Beta" },
      { label: "θ", tex: "\\theta |", hint: "Theta" },
      { label: "λ", tex: "\\lambda |", hint: "Lambda" },
      { label: "μ", tex: "\\mu |", hint: "Mu" },
      { label: "Ω", tex: "\\Omega |", hint: "Omega" },
      { label: "sen", tex: "\\sin(|)", hint: "Seno" },
      { label: "cos", tex: "\\cos(|)", hint: "Coseno" },
      { label: "log", tex: "\\log(|)", hint: "Logaritmo" },
    ],
  },
];

const EXAMPLES: { label: string; tex: string }[] = [
  { label: "Cuadrática", tex: "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}" },
  { label: "Pitágoras", tex: "a^2+b^2=c^2" },
  { label: "Ley de Ohm", tex: "V=I\\cdot R" },
  { label: "Potencia", tex: "P=V\\cdot I\\cdot\\cos\\varphi" },
  { label: "Derivada", tex: "f'(x)=\\lim_{h\\to 0}\\frac{f(x+h)-f(x)}{h}" },
];

type MathModule = typeof import("./math");
let mathModule: Promise<MathModule> | null = null;
function loadMath(): Promise<MathModule> {
  mathModule ??= import("./math");
  return mathModule;
}

export function EquationDialog({
  open,
  initial,
  editing,
  color,
  onClose,
  onDone,
}: {
  open: boolean;
  initial: EquationValue | null;
  editing: boolean;
  /** The color the board is drawing with (#rrggbb). */
  color: string;
  onClose: () => void;
  onDone: (value: EquationValue, picture: RenderedEquation) => void;
}) {
  const [latex, setLatex] = useState("");
  const [size, setSize] = useState<EquationValue["size"]>("m");
  const [math, setMath] = useState<MathModule | null>(null);
  const [preview, setPreview] = useState<RenderedEquation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setLatex(initial?.latex ?? "");
    setSize(initial?.size ?? "m");
    setPreview(null);
    setError(null);
    loadMath().then(setMath, (e) => setError(`No se pudo cargar el dibujo de ecuaciones: ${errorMessage(e)}`));
  }, [open, initial]);

  // The preview follows what is written, a moment after each key.
  useEffect(() => {
    if (!open || !math) return;
    const t = setTimeout(() => {
      if (!latex.trim()) {
        setPreview(null);
        setError(null);
        return;
      }
      try {
        setPreview(math.renderEquation(latex, { fontSize: FONT[size], color }));
        setError(null);
      } catch (e) {
        setPreview(null);
        setError(errorMessage(e));
      }
    }, 150);
    return () => clearTimeout(t);
  }, [open, math, latex, size, color]);

  const insert = (tex: string) => {
    const el = area.current;
    const at = tex.indexOf("|");
    const clean = tex.replace("|", "");
    const start = el?.selectionStart ?? latex.length;
    const end = el?.selectionEnd ?? latex.length;
    const next = latex.slice(0, start) + clean + latex.slice(end);
    setLatex(next);
    const caret = start + (at >= 0 ? at : clean.length);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  };

  const submit = (e: FormEvent | { preventDefault(): void }) => {
    e.preventDefault();
    if (!math) return;
    try {
      const picture = math.renderEquation(latex, { fontSize: FONT[size], color });
      onDone({ latex: latex.trim(), size }, picture);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Modal open={open} title={editing ? "Editar ecuación" : "Ecuación"} onClose={onClose}>
      <form onSubmit={submit} className="eq" data-testid="equation">
        {GROUPS.map((g) => (
          <div key={g.title} className="eq-keys" role="group" aria-label={g.title}>
            {g.keys.map((k) => (
              <button key={k.hint} type="button" className="eq-key" title={k.hint} aria-label={k.hint} onClick={() => insert(k.tex)}>
                {k.label}
              </button>
            ))}
          </div>
        ))}
        <label className="field">
          <span>
            La ecuación, en LaTeX (por ejemplo <code>x^2 + \frac{"{1}{2}"}</code>)
          </span>
          <textarea
            ref={area}
            className="eq-input"
            value={latex}
            onChange={(e) => setLatex(e.target.value)}
            rows={3}
            spellCheck={false}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(e);
            }}
          />
        </label>
        <div className="eq-examples">
          <span>Ejemplos:</span>
          {EXAMPLES.map((x) => (
            <button key={x.label} type="button" className="btn btn--small" onClick={() => setLatex(x.tex)}>
              {x.label}
            </button>
          ))}
        </div>
        <div className="eq-preview" aria-live="polite">
          {!math && !error && <span className="eq-preview__msg">Preparando…</span>}
          {preview && <img src={preview.dataURL} alt={`Ecuación: ${latex}`} width={preview.width} height={preview.height} />}
          {math && !preview && !error && <span className="eq-preview__msg">Acá vas a ver cómo queda.</span>}
          {error && <span className="eq-preview__error">{error}</span>}
        </div>
        <div className="eq-foot">
          <span className="tl-seg" role="group" aria-label="Tamaño">
            {(["s", "m", "l"] as const).map((s) => (
              <button key={s} type="button" className="btn btn--small" aria-pressed={size === s} onClick={() => setSize(s)}>
                {s === "s" ? "Chica" : s === "m" ? "Mediana" : "Grande"}
              </button>
            ))}
          </span>
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn btn--primary" disabled={!preview}>{editing ? "Guardar cambios" : "Poner en la pizarra"}</button>
        </div>
      </form>
    </Modal>
  );
}
