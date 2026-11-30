"use client";

import { useState } from "react";

/** A card's cover: the image kept in Drive (through the app's API), or a plain placeholder. */
export function Cover({ src, version, placeholder }: { src: string | null; version: number | null; placeholder: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="card__cover">
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`${src}?v=${version ?? 0}`} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <span className="card__placeholder" aria-hidden="true">
          {placeholder}
        </span>
      )}
    </div>
  );
}
