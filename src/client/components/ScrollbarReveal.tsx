"use client";

import { useEffect } from "react";

/** How long a scrollbar stays visible after the last scroll. */
const AFTER_SCROLL_MS = 1100;
/** How close to a scrollable area's edge the mouse brings its scrollbar back (px). */
const EDGE = 18;

function scrollsY(el: Element, style: CSSStyleDeclaration): boolean {
  return el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(style.overflowY);
}

function scrollsX(el: Element, style: CSSStyleDeclaration): boolean {
  return el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(style.overflowX);
}

/**
 * Scrollbars stay out of sight (0.4.8): the blue line on the right shows while scrolling, and when
 * the mouse gets near the edge where it is, so it can be grabbed. The CSS hides the thumb unless its
 * element has `data-sb` (just scrolled) or `data-sb-near` (mouse at the edge); under the mouse or
 * being dragged it is always visible.
 */
export function ScrollbarReveal() {
  useEffect(() => {
    const timers = new WeakMap<Element, number>();
    let near: Element | null = null;
    let frame = 0;
    let last: MouseEvent | null = null;

    const onScroll = (e: Event) => {
      const el = e.target === document ? document.documentElement : (e.target as Element | null);
      if (!el || !(el instanceof Element)) return;
      if (!el.hasAttribute("data-sb")) el.setAttribute("data-sb", "");
      window.clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => el.removeAttribute("data-sb"), AFTER_SCROLL_MS));
    };

    // The scrollable area whose scrollbar is under (or right next to) the mouse, if any.
    const edgeOf = (e: MouseEvent): Element | null => {
      for (let el = e.target instanceof Element ? e.target : null; el; el = el.parentElement) {
        const style = getComputedStyle(el);
        const y = scrollsY(el, style);
        const x = scrollsX(el, style);
        if (!y && !x) continue;
        const r = el.getBoundingClientRect();
        if ((y && e.clientX >= r.right - EDGE) || (x && e.clientY >= r.bottom - EDGE)) return el;
      }
      return null;
    };

    const onMove = (e: MouseEvent) => {
      last = e;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const el = last ? edgeOf(last) : null;
        if (el === near) return;
        near?.removeAttribute("data-sb-near");
        el?.setAttribute("data-sb-near", "");
        near = el;
      });
    };
    const onLeave = () => {
      near?.removeAttribute("data-sb-near");
      near = null;
    };

    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    document.addEventListener("mousemove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      document.removeEventListener("mousemove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
