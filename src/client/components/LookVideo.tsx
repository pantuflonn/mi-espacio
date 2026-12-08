"use client";

import { useEffect, useRef } from "react";
import { useWorkspace } from "./Workspace";

/**
 * A banner or a background that is a video: it plays on a loop, with no sound and no controls,
 * behind everything else. With Ajustes › Apariencia › «Videos de los perfiles en movimiento» off, it
 * stays on its first frame. Windows' «Mostrar animaciones» doesn't stop it: it is off on many PCs
 * for speed, and the person chose this video to move. `fixed` is the page background: it stays still
 * while the page scrolls, like a background image does.
 */
export function LookVideo({ url, fixed = false }: { url: string; fixed?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const still = useWorkspace().session.profileVideosStill;
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true; // autoplay only works without sound
    if (still) {
      v.pause();
      v.currentTime = 0;
      return;
    }
    v.play().catch(() => undefined);
  }, [url, still]);
  return (
    <video
      ref={ref}
      className={fixed ? "look-video look-video--fixed" : "look-video"}
      src={url}
      muted
      loop
      autoPlay={!still}
      playsInline
      preload="auto"
      disablePictureInPicture
      disableRemotePlayback
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}
