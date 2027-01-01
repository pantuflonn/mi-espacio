"use client";

import { useCallback, useState, type DragEvent, type HTMLAttributes } from "react";

type Props = Partial<HTMLAttributes<HTMLElement>> & Record<string, unknown>;

/**
 * Dragging a document onto a folder moves it there. It goes on top of useSortable (the same drag also
 * reorders, when the order is the person's own): `source` wraps a document card's props and `target`
 * those of whatever stands for a folder (its card, or its name in «Inicio / Facultad / …»).
 * `reset` stops the reordering drag: a moved card leaves the page, so its dragend never arrives.
 */
export function useDropIntoFolder(onMove: (docId: string, folderId: string) => void, reset: () => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const stop = useCallback(() => {
    setDragging(null);
    setOver(null);
  }, []);

  const source = useCallback(
    (docId: string, base: Props = {}): Props => ({
      ...base,
      draggable: true,
      "data-dragging": dragging === docId ? "true" : undefined,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        setDragging(docId);
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/x-mi-espacio", docId);
        base.onDragStart?.(e);
      },
      onDragEnd: (e: DragEvent<HTMLElement>) => {
        stop();
        base.onDragEnd?.(e);
      },
    }),
    [dragging, stop],
  );

  const target = useCallback(
    (folderId: string, base: Props = {}): Props => ({
      ...base,
      "data-drop-into": dragging && over === folderId ? "true" : undefined,
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!dragging) return base.onDragOver?.(e);
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(folderId);
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        // Passing over what is inside the card is not leaving it.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((f) => (f === folderId ? null : f));
        base.onDragLeave?.(e);
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        if (!dragging) return base.onDrop?.(e);
        e.preventDefault();
        const docId = dragging;
        stop();
        reset();
        onMove(docId, folderId);
      },
    }),
    [dragging, over, onMove, reset, stop],
  );

  return { source, target };
}
