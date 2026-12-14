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
  disabled?: boolean;
  /** An on/off or one-of-several choice: shows a ✓ when on. */
  checked?: boolean;
  /** Part of a group where only one is on (Chicas/Medianas/Grandes), not an on/off. */
  radio?: boolean;
  /** Choosing it leaves the menu open (to try a size, a toggle…). */
  keepOpen?: boolean;
  /** A small title over the items that follow; not something to choose. */
  heading?: boolean;
}

/**
 * A small actions menu ("⋯"). The list floats above everything (rendered at the end of the page),
 * so the sidebar or the edge of the window never cuts it: it opens below the button, aligned to
 * its right edge, and moves left, right or above as needed to stay inside the window.
 */
export function Menu({
  label,
  items,
  trigger,
  triggerClassName = "btn btn--icon",
  align = "right",
}: {
  label: string;
  items: MenuItem[];
  trigger?: ReactNode;
  triggerClassName?: string;
  /** Which edge of the button the list lines up with. */
  align?: "left" | "right";
}) {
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
      let left = align === "left" ? b.left : b.right - l.width;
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
  }, [open, align]);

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
        className={triggerClassName}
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
              .map((item) => {
                const checkable = item.checked !== undefined;
                const role = checkable ? (item.radio ? "menuitemradio" : "menuitemcheckbox") : "menuitem";
                const cls = [item.danger ? "danger" : "", checkable ? "menu__check" : "", item.checked ? "is-on" : ""].filter(Boolean).join(" ") || undefined;
                return (
                  <div key={item.label} style={{ display: "contents" }}>
                    {item.separatorBefore && <hr />}
                    {item.heading ? (
                      <div className="menu__heading" role="presentation">
                        {item.label}
                      </div>
                    ) : item.href ? (
                      <a role="menuitem" href={item.href} className={cls} onClick={() => setOpen(false)}>
                        {item.label}
                      </a>
                    ) : (
                      <button
                        type="button"
                        role={role}
                        aria-checked={checkable ? !!item.checked : undefined}
                        className={cls}
                        disabled={item.disabled}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!item.keepOpen) setOpen(false);
                          item.onSelect?.();
                        }}
                      >
                        {item.label}
                      </button>
                    )}
                  </div>
                );
              })}
          </div>,
          document.body,
        )}
    </div>
  );
}
