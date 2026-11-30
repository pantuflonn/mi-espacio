"use client";

import { useCallback, useRef } from "react";
import { api, errorMessage } from "../api";
import { prepareCover } from "../image";
import { useToast } from "./Toasts";

/** Opens the file picker for a cover image and uploads it (to Drive, through the API). */
export function useCoverPicker(onDone: () => void) {
  const input = useRef<HTMLInputElement | null>(null);
  const target = useRef<string>("");
  const toast = useToast();

  const pick = useCallback((endpoint: string) => {
    target.current = endpoint;
    input.current?.click();
  }, []);

  const element = (
    <input
      ref={input}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
      className="visually-hidden"
      tabIndex={-1}
      aria-hidden="true"
      onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try {
          const blob = await prepareCover(file);
          await api(target.current, { method: "PUT", headers: { "Content-Type": blob.type || file.type }, body: blob });
          toast.info("Portada actualizada");
          onDone();
        } catch (err) {
          toast.error(`No se pudo cambiar la portada: ${errorMessage(err)}`);
        }
      }}
    />
  );
  return { pick, element };
}
