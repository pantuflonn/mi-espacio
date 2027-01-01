"use client";

import { useCallback, useState, type DragEvent } from "react";

/**
 * Drag-and-drop reordering for a grid of cards (HTML5 drag events, no library). Returns props for
 * each card and calls `onReorder` with the new id order when a card is dropped.
 */
export function useSortable(ids: string[], enabled: boolean, onReorder: (ids: string[]) => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: "before" | "after" } | null>(null);

  const itemProps = useCallback(
    (id: string) => {
      if (!enabled) return {};
      return {
        draggable: true,
        "data-dragging": dragging === id ? "true" : undefined,
        "data-drop": drop?.id === id && dragging !== id ? drop.side : undefined,
        onDragStart: (e: DragEvent) => {
          setDragging(id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/x-mi-espacio", id);
        },
        onDragOver: (e: DragEvent<HTMLElement>) => {
          if (!dragging) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          setDrop({ id, side: e.clientX < r.left + r.width / 2 ? "before" : "after" });
        },
        onDragLeave: () => setDrop((d) => (d?.id === id ? null : d)),
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          if (dragging && drop && dragging !== drop.id) {
            const rest = ids.filter((x) => x !== dragging);
            let at = rest.indexOf(drop.id);
            if (drop.side === "after") at += 1;
            rest.splice(at, 0, dragging);
            onReorder(rest);
          }
          setDragging(null);
          setDrop(null);
        },
        onDragEnd: () => {
          setDragging(null);
          setDrop(null);
        },
      };
    },
    [dragging, drop, enabled, ids, onReorder],
  );

  /** Forgets the drag in course (the card was dropped somewhere that isn't this grid). */
  const reset = useCallback(() => {
    setDragging(null);
    setDrop(null);
  }, []);

  /** Keyboard/menu alternative to dragging: move one place left or right. */
  const move = useCallback(
    (id: string, delta: -1 | 1) => {
      const i = ids.indexOf(id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= ids.length) return;
      const next = [...ids];
      [next[i], next[j]] = [next[j], next[i]];
      onReorder(next);
    },
    [ids, onReorder],
  );

  return { itemProps, move, reset };
}
