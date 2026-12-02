"use client";

import { useEffect, useRef } from "react";

/**
 * A banner or a background that is a video: it plays on a loop, with no sound and no controls,
 * behind everything else. With «reducir movimiento» on, it stays on its first frame. `fixed` is the
 * page background: it stays still while the page scrolls, like a background image does.
 */
export function LookVideo({ url, fixed = false }: { url: string; fixed?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true; // autoplay only works without sound
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still) {
      v.pause();
      return;
    }
    v.play().catch(() => undefined);
  }, [url]);
  return (
    <video
      ref={ref}
      className={fixed ? "look-video look-video--fixed" : "look-video"}
      src={url}
      muted
      loop
      autoPlay
      playsInline
      preload="auto"
      disablePictureInPicture
      disableRemotePlayback
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}
