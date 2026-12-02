"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { SessionDTO } from "@/shared/types";
import { PROFILE_FILE_MAX_BYTES } from "@/shared/limits";
import { api, errorMessage } from "../api";
import { APP_NAME } from "@/shared/brand";
import { prepareCover } from "../image";
import { Avatar } from "./Profile";

/**
 * The first time someone enters (with accounts on): the name others see and, if they want, a photo.
 * Both are Mi espacio's own: the Google account's name and photo are never used, and changing them
 * here doesn't change anything at Google. Everyone else goes straight in.
 */
export function ProfileSetup({ session, children }: { session: SessionDTO; children: ReactNode }) {
  if (session.profileSetup) return <>{children}</>;
  return <SetupForm session={session} />;
}

function SetupForm({ session }: { session: SessionDTO }) {
  // Only a name the person chose here before (never the Google account's).
  const [name, setName] = useState(session.profile.displayName === session.username ? "" : session.profile.displayName);
  const [username, setUsername] = useState(session.username);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(session.profile.avatarUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setPhoto(await prepareCover(file, 512, { maxBytes: PROFILE_FILE_MAX_BYTES, what: "La foto" }));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const removePhoto = async () => {
    setPhoto(null);
    setPreview(null);
    if (session.profile.hasOwnAvatar) await api("/api/profile/avatar", { method: "DELETE" }).catch(() => undefined);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (photo) await api("/api/profile/avatar", { method: "PUT", headers: { "Content-Type": photo.type || "image/webp" }, body: photo });
      await api("/api/profile", { method: "PATCH", json: { name, username, setup: true } });
      window.location.reload();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form className="login__box setup-profile" onSubmit={submit} style={{ width: "min(520px, 100%)" }}>
        <h1>Tu perfil en {APP_NAME}</h1>
        <p>
          Elegí cómo te ven los demás: con tu nombre o tu @usuario te encuentran tus amigos. Lo que pongas acá no cambia nada en tu cuenta de Google.
        </p>
        {error && <div className="notice notice--error">{error}</div>}
        <div className="setup-profile__photo">
          <Avatar profile={{ displayName: name.trim() || "?", avatarUrl: preview, hasOwnAvatar: !!preview }} size={84} />
          <div className="setup-profile__photo-actions">
            <button type="button" className="btn btn--small" onClick={() => fileInput.current?.click()} disabled={busy}>
              {preview ? "Cambiar foto…" : "Elegir foto…"}
            </button>
            {preview && (
              <button type="button" className="btn btn--small" onClick={() => void removePhoto()} disabled={busy}>
                Sin foto
              </button>
            )}
            <small className="field__hint field__hint--left">Opcional. Si no elegís una, se muestran tus iniciales.</small>
          </div>
        </div>
        <label className="field">
          <span>Nombre</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus required placeholder="Cómo querés que te vean" />
        </label>
        <label className="field">
          <span>Nombre de usuario</span>
          <span className="pp-handle-input">
            <span aria-hidden="true">@</span>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/\s+/g, ""))}
              maxLength={20}
              autoComplete="off"
              spellCheck={false}
            />
          </span>
          <small className="field__hint field__hint--left">Único: así te encuentran. Letras sin tilde, números, punto y guion bajo.</small>
        </label>
        <button type="submit" className="btn btn--primary btn--google" disabled={busy || !name.trim() || username.length < 3}>
          {busy ? "Guardando…" : `Entrar a ${APP_NAME}`}
        </button>
        <p style={{ fontSize: 13, marginBottom: 0 }}>Podés cambiar todo después desde tu perfil.</p>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void pick(file);
          }}
        />
      </form>
    </main>
  );
}
