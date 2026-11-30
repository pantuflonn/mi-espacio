import type { ReactNode } from "react";

/**
 * One block of Ajustes: a title with a short line about what's inside, then its parts. The block
 * sits on a soft background so each one reads apart from the next without a hard box (globals.css,
 * «settings»).
 */
export function SettingsPanel({ id, title, intro, children }: { id: string; title: string; intro?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-panel" aria-labelledby={id} data-testid={`ajustes-${id}`}>
      <header className="set-panel__head">
        <h2 id={id}>{title}</h2>
        {intro && <p>{intro}</p>}
      </header>
      {children}
    </section>
  );
}

/** A part of a block (Tema, Barra lateral, Sesiones…), with a thin line between parts. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="set-group">
      {title && <h3 className="set-group__title">{title}</h3>}
      {children}
    </div>
  );
}
