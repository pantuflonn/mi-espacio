"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { SettingsLink } from "../settingsNav";
import { APP_NAME } from "@/shared/brand";
import type { ProfileDTO } from "@/shared/types";
import { PROFILE_FILE_MAX_BYTES } from "@/shared/limits";
import { api, errorMessage } from "../api";
import { prepareCover } from "../image";
import { sync } from "../editor/sync";
import { usePinConfirm } from "./PinDialog";
import { useToast } from "./Toasts";
import { storageName, useWorkspace } from "./Workspace";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "")).toUpperCase() || "?";
}

/** The profile photo, or the initials of the name when there is none. */
export function Avatar({ profile, size }: { profile: ProfileDTO; size: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [profile.avatarUrl]);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {profile.avatarUrl && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={profile.avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      ) : (
        initials(profile.displayName)
      )}
    </span>
  );
}

/**
 * The circle at the top right: the profile photo, and a panel with everything about the profile.
 * One click opens the panel; two clicks go straight to your profile.
 */
export function ProfileButton() {
  const router = useRouter();
  const { session, setProfile } = useWorkspace();
  const toast = useToast();
  const { confirmWithPin, pinDialog } = usePinConfirm();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(session.profile.displayName);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const local = session.storageMode === "local";
  const signedIn = session.login === "google";
  // The desktop app opens directly with the PC's account: it is still the person's Google account.
  const hasAccount = session.account;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const saveName = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      setProfile(await api<ProfileDTO>("/api/profile", { method: "PATCH", json: { name } }));
      setEditing(false);
      toast.info("Nombre actualizado");
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="profile" ref={root}>
      <button
        type="button"
        className="profile__button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Perfil de ${session.profile.displayName}`}
        title={`${session.profile.displayName} · doble clic: ver tu perfil`}
        onClick={(e) => {
          // The second click of a double click: to the profile (the panel the first one opened closes).
          if (e.detail >= 2) {
            setOpen(false);
            router.push("/perfil");
            return;
          }
          setOpen((o) => !o);
          setEditing(false);
          setName(session.profile.displayName);
        }}
      >
        <Avatar profile={session.profile} size={34} />
      </button>
      {pinDialog}
      {open && (
        <div className="profile__panel" role="dialog" aria-label="Tu perfil">
          <div className="profile__head">
            <button type="button" className="profile__photo" title="Cambiar foto" onClick={() => fileInput.current?.click()} disabled={busy}>
              <Avatar profile={session.profile} size={72} />
              <span className="profile__photo-edit">Cambiar</span>
            </button>
            <div className="profile__who">
              {editing ? (
                <form onSubmit={saveName} className="profile__name-form">
                  <label className="visually-hidden" htmlFor="perfil-nombre">Nombre</label>
                  <input id="perfil-nombre" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
                  <div style={{ display: "flex", gap: 6 }}>
                    <button type="submit" className="btn btn--small btn--primary" disabled={busy || !name.trim()}>Guardar</button>
                    <button type="button" className="btn btn--small" onClick={() => setEditing(false)}>Cancelar</button>
                  </div>
                </form>
              ) : (
                <>
                  <strong className="profile__name">{session.profile.displayName}</strong>
                  <button type="button" className="profile__link" onClick={() => setEditing(true)}>Cambiar nombre</button>
                </>
              )}
              {hasAccount && <span className="profile__meta">{session.user.email}</span>}
            </div>
          </div>
          <dl className="profile__facts">
            <div>
              <dt>Documentos guardados en</dt>
              <dd>
                {local ? `${session.driveSaveAll ? "esta PC y Google Drive" : "esta PC"}${session.pcFolder ? ` (Documentos › ${APP_NAME} documentos)` : ""}` : session.storageWhere === "device" ? "esta PC" : `Google Drive (${session.drive.account ?? session.user.email})`}
              </dd>
            </div>
            <div>
              <dt>Cuenta</dt>
              <dd>
                {session.cloud.connected
                  ? "Google · sesión guardada en esta PC"
                  : session.guest
                    ? "modo local (sin cuenta, solo esta PC)"
                    : !hasAccount
                    ? "sin inicio de sesión (solo esta PC)"
                    : session.desktop
                      ? "Google · se abre directo en esta PC"
                      : "Google"}
              </dd>
            </div>
          </dl>
          <div className="profile__actions">
            <Link href="/perfil" className="btn btn--small btn--primary" onClick={() => setOpen(false)}>Ver mi perfil</Link>
            <SettingsLink section="cuenta" className="btn btn--small" onClick={() => setOpen(false)}>Ajustes</SettingsLink>
            {session.guest && (
              <a href="/entrar?cambiar=1" className="btn btn--small">Entrar con Google</a>
            )}
          </div>
          {(signedIn || (session.cloud.required && session.cloud.connected)) && (
            <div className="profile__leave">
              {session.desktop && session.cloud.required && session.cloud.connected && (
                <a href="/entrar?cambiar=1" className="btn btn--small">Cambiar de cuenta</a>
              )}
              {signedIn && (
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={async () => {
                    const ask = sync.hasPending() ? `Hay cambios que todavía no se subieron a ${storageName(session)}. Se subirán la próxima vez que entres desde este navegador. ¿Cerrar sesión?` : "¿Cerrar sesión?";
                    if (!window.confirm(ask)) return;
                    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
                    window.location.href = "/login";
                  }}
                >
                  Cerrar sesión
                </button>
              )}
              {!signedIn && session.cloud.required && session.cloud.connected && (
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={async () => {
                    if (!window.confirm(`¿Cerrar sesión? Para volver a usar ${APP_NAME} vas a tener que entrar con Google de nuevo. Tus documentos siguen en esta PC.`)) return;
                    try {
                      const done = await confirmWithPin({ title: "Cerrar sesión", confirmText: "Cerrar sesión" }, async (pin) => {
                        await api("/api/social", { method: "DELETE", json: { pin } });
                      });
                      if (done) window.location.href = "/entrar";
                    } catch (err) {
                      toast.error(errorMessage(err));
                    }
                  }}
                >
                  Cerrar sesión
                </button>
              )}
            </div>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setBusy(true);
              try {
                const blob = await prepareCover(file, 512, { maxBytes: PROFILE_FILE_MAX_BYTES, what: "La foto" });
                setProfile(await api<ProfileDTO>("/api/profile/avatar", { method: "PUT", headers: { "Content-Type": blob.type || file.type }, body: blob }));
                toast.info("Foto de perfil actualizada");
              } catch (err) {
                toast.error(`No se pudo cambiar la foto: ${errorMessage(err)}`);
              } finally {
                setBusy(false);
              }
            }}
          />
        </div>
      )}
    </div>
  );
}
