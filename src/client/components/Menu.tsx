"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  href?: string;
  danger?: boolean;
  separatorBefore?: boolean;
  hidden?: boolean;
}

/**
 * A small actions menu ("⋯"). The list floats above everything (rendered at the end of the page),
 * so the sidebar or the edge of the window never cuts it: it opens below the button, aligned to
 * its right edge, and moves left, right or above as needed to stay inside the window.
 */
export function Menu({ label, items, trigger }: { label: string; items: MenuItem[]; trigger?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !button.current || !list.current) return;
    const place = () => {
      const b = button.current!.getBoundingClientRect();
      const l = list.current!.getBoundingClientRect();
      const margin = 8;
      let left = b.right - l.width;
      left = Math.max(margin, Math.min(left, window.innerWidth - l.width - margin));
      let top = b.bottom + 4;
      if (top + l.height > window.innerHeight - margin && b.top - l.height - 4 >= margin) top = b.top - l.height - 4;
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!button.current?.contains(t) && !list.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="menu">
      <button
        ref={button}
        type="button"
        className="btn btn--icon"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          setPos(null);
          setOpen((o) => !o);
        }}
      >
        {trigger ?? "⋯"}
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            className="menu__list"
            role="menu"
            aria-label={label}
            style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? "visible" : "hidden" }}
          >
            {items
              .filter((i) => !i.hidden)
              .map((item) => (
                <div key={item.label} style={{ display: "contents" }}>
                  {item.separatorBefore && <hr />}
                  {item.href ? (
                    <a role="menuitem" href={item.href} className={item.danger ? "danger" : undefined} onClick={() => setOpen(false)}>
                      {item.label}
                    </a>
                  ) : (
                    <button
                      type="button"
                      role="menuitem"
                      className={item.danger ? "danger" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        item.onSelect?.();
                      }}
                    >
                      {item.label}
                    </button>
                  )}
                </div>
              ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
