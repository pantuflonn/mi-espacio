"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ProfileDTO, PublicProfileDTO } from "@/shared/types";
import { PROFILE_FILE_MAX_BYTES, PROFILE_VIDEO_MAX_SECONDS, isProfileVideo, megabytes } from "@/shared/limits";
import { api, errorMessage } from "../api";
import { prepareCover } from "../image";
import { inspectLookFile, withVideoType } from "../lookMedia";
import { useTone, type Tone } from "../tone";
import { Favorites } from "../components/Favorites";
import { Menu } from "../components/Menu";
import { ConfirmModal, Modal } from "../components/Modal";
import { LookVideo } from "../components/LookVideo";
import { FollowListModal, ReportDialog, RequestsModal } from "../components/People";
import { Avatar } from "../components/Profile";
import { ProfileShelf } from "../components/ProfileShelf";
import { useToast } from "../components/Toasts";
import { useWorkspace } from "../components/Workspace";

export { PeopleList } from "../components/People";

const SERVICE_NAME = { steam: "Steam", discord: "Discord" } as const;

/**
 * A profile: photo, name, @username, bio, followers and following, the Steam and Discord accounts
 * actually linked (and shown), Favoritos, and beside it the Documentos / Carpetas the owner shows.
 * Your own profile can be edited here (also whether it is public or private); someone else's can be
 * followed, reported or blocked. The account, preferences, security and services are in Ajustes.
 */
export function ProfileView({ id }: { id?: string }) {
  const { session } = useWorkspace();
  const router = useRouter();
  const [profile, setProfile] = useState<PublicProfileDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const userId = id ?? session.user.id;

  const load = useCallback(async () => {
    try {
      const p = await api<PublicProfileDTO>(`/api/people/${userId}`);
      if (id && p.isMe) {
        router.replace("/perfil");
        return;
      }
      setProfile(p);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id, router, userId]);
  useEffect(() => {
    void load();
  }, [load]);
  const backgroundTone = useTone(profile?.backgroundUrl ?? null, profile?.backgroundColor ?? null, profile?.backgroundVideo ?? false);

  if (error) {
    return (
      <div className="page">
        <div className="crumbs"><Link href="/">← Inicio</Link></div>
        <div className="notice notice--error">{error}</div>
      </div>
    );
  }
  if (!profile) return <div className="page">Cargando…</div>;

  // The background (the space around the card) is the owner's: an image and/or a color, or the theme's.
  return (
    <div
      className={profile.backgroundVideo ? "pp-layout pp-layout--video" : "pp-layout"}
      {...lookAttrs(profile.backgroundUrl, profile.backgroundColor, backgroundTone)}
      style={lookStyle(profile.backgroundUrl, profile.backgroundColor, profile.backgroundVideo)}
    >
      {profile.backgroundUrl && profile.backgroundVideo && <LookVideo url={profile.backgroundUrl} fixed />}
      <div className="page profile-page">
        <ProfileCard profile={profile} onChanged={setProfile} onReload={load} />
        <Favorites profile={profile} onChanged={(showcase) => setProfile({ ...profile, showcase })} />
      </div>
      {(profile.isMe || profile.canSee) && <ProfileShelf profile={profile} />}
    </div>
  );
}

function ProfileCard({ profile, onChanged, onReload }: { profile: PublicProfileDTO; onChanged: (p: PublicProfileDTO) => void; onReload: () => Promise<void> }) {
  const { session, setProfile } = useWorkspace();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(profile.displayName);
  const [username, setUsername] = useState(profile.username);
  const [bio, setBio] = useState(profile.bio);
  const [isPrivate, setIsPrivate] = useState(profile.private);
  const [busy, setBusy] = useState(false);
  // The open list (followers / following) is in the address (`?lista=`): after opening someone from
  // it, «←» comes back to the profile with the list still open, to keep going through it.
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const listParam = params.get("lista");
  const list = !profile.canSee ? null : listParam === "seguidores" ? "followers" : listParam === "seguidos" ? "following" : null;
  const setList = useCallback(
    (which: "followers" | "following" | null) => {
      const next = new URLSearchParams(params.toString());
      if (which) next.set("lista", which === "followers" ? "seguidores" : "seguidos");
      else next.delete("lista");
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );
  const [requests, setRequests] = useState(false);
  const [lookOpen, setLookOpen] = useState<LookPart | null>(null);
  const bannerTone = useTone(profile.bannerUrl, profile.bannerColor, profile.bannerVideo);
  const fileInput = useRef<HTMLInputElement>(null);
  const avatarProfile: ProfileDTO = { displayName: profile.displayName, avatarUrl: profile.avatarUrl, hasOwnAvatar: false };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const p = await api<ProfileDTO & { bio: string; username: string; private: boolean }>("/api/profile", {
        method: "PATCH",
        json: session.guest ? { name, bio } : { username, name, bio, private: isPrivate },
      });
      setProfile({ displayName: p.displayName, avatarUrl: p.avatarUrl, hasOwnAvatar: p.hasOwnAvatar });
      onChanged({ ...profile, displayName: p.displayName, bio: p.bio, avatarUrl: p.avatarUrl, username: p.username, private: p.private });
      setEditing(false);
      toast.info("Perfil actualizado");
      // Going public lets in everyone who had asked: the counters change.
      if (profile.private && !p.private) await onReload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      className="pp-card"
      aria-label={`Perfil de ${profile.displayName}`}
      {...lookAttrs(profile.bannerUrl, profile.bannerColor, bannerTone)}
      style={lookStyle(profile.bannerUrl, profile.bannerColor, profile.bannerVideo)}
    >
      {profile.bannerUrl && profile.bannerVideo && <LookVideo url={profile.bannerUrl} />}
      {/* The banner covers the whole card; this top space shows it above the photo. */}
      <div className="pp-cover">
        {profile.isMe && (
          <div className="pp-cover__edit">
            <button type="button" className="btn btn--small" onClick={() => setLookOpen("banner")}>
              Cambiar banner
            </button>
            <button type="button" className="btn btn--small" onClick={() => setLookOpen("background")}>
              Cambiar fondo
            </button>
          </div>
        )}
      </div>
      <div className="pp-body">
        <div className="pp-top">
          {profile.isMe ? (
            <button type="button" className="pp-photo" title="Cambiar foto" onClick={() => fileInput.current?.click()} disabled={busy}>
              <Avatar profile={session.profile} size={120} />
              <span className="profile__photo-edit">Cambiar</span>
            </button>
          ) : (
            <span className="pp-photo pp-photo--static">
              <Avatar profile={avatarProfile} size={120} />
            </span>
          )}
          {profile.isMe && !editing && (
            <div className="pp-actions">
              {profile.pendingRequests > 0 && (
                <button type="button" className="btn btn--small" onClick={() => setRequests(true)}>
                  Solicitudes ({profile.pendingRequests})
                </button>
              )}
              <button
                type="button"
                className="btn btn--small pp-edit-btn"
                onClick={() => {
                  setName(profile.displayName);
                  setUsername(profile.username);
                  setBio(profile.bio);
                  setIsPrivate(profile.private);
                  setEditing(true);
                }}
              >
                Editar perfil
              </button>
            </div>
          )}
          {!profile.isMe && <OtherActions profile={profile} onChanged={onChanged} onReload={onReload} />}
        </div>
        {editing ? (
          <form className="pp-edit" onSubmit={save}>
            <label className="field">
              <span>Nombre</span>
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
            </label>
            {!session.guest && (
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
            )}
            <label className="field">
              <span>Bio</span>
              <textarea rows={3} value={bio} onChange={(e) => setBio(e.target.value)} maxLength={300} placeholder="Contá algo sobre vos" />
              <small className="field__hint">{bio.length}/300</small>
            </label>
            {!session.guest && (
            <fieldset className="choice-group choice-group--two">
              <legend>Privacidad del perfil</legend>
              <label className="choice" data-selected={!isPrivate}>
                <input type="radio" name="privacidad" checked={!isPrivate} onChange={() => setIsPrivate(false)} />
                <span className="choice__text">
                  Público
                  <small>Cualquiera con cuenta ve tu perfil, tus favoritos y las carpetas que muestres.</small>
                </span>
              </label>
              <label className="choice" data-selected={isPrivate}>
                <input type="radio" name="privacidad" checked={isPrivate} onChange={() => setIsPrivate(true)} />
                <span className="choice__text">
                  Privado
                  <small>Los demás ven tu nombre y tu foto. Para ver el resto te mandan una solicitud.</small>
                </span>
              </label>
            </fieldset>
            )}
            <div className="pp-edit__actions">
              <button type="submit" className="btn btn--primary btn--small" disabled={busy || !name.trim() || (!session.guest && username.length < 3)}>Guardar</button>
              <button type="button" className="btn btn--small" onClick={() => setEditing(false)}>Cancelar</button>
            </div>
          </form>
        ) : (
          <div className="pp-head">
            <div className="pp-who">
              <h1 className="pp-name">{profile.displayName}</h1>
              {!session.guest && (
              <p className="pp-handle">
                @{profile.username}
                {profile.private && <span className="pp-tag" title="Perfil privado">🔒 Privado</span>}
                {profile.followsMe && <span className="pp-tag">Te sigue</span>}
                {profile.suspended && <span className="pp-tag pp-tag--danger">Suspendida</span>}
              </p>
              )}
              {profile.bio ? (
                <p className="pp-bio">{profile.bio}</p>
              ) : profile.isMe ? (
                <p className="pp-bio pp-bio--empty">Todavía no escribiste tu bio.</p>
              ) : null}
            </div>
            {!session.guest && (
            <div className="pp-stats" aria-label="Seguidores y seguidos">
              <button type="button" className="pp-stat" disabled={!profile.canSee} onClick={() => setList("followers")} title={profile.canSee ? "Ver seguidores" : undefined}>
                <strong>{profile.followers}</strong>
                <small>{profile.followers === 1 ? "seguidor" : "seguidores"}</small>
              </button>
              <span className="pp-stats__sep" aria-hidden="true" />
              <button type="button" className="pp-stat" disabled={!profile.canSee} onClick={() => setList("following")} title={profile.canSee ? "Ver seguidos" : undefined}>
                <strong>{profile.following}</strong>
                <small>{profile.following === 1 ? "seguido" : "seguidos"}</small>
              </button>
            </div>
            )}
          </div>
        )}
        {profile.isMe && session.guest && (
          <p className="pp-guest" role="note">
            <span>Modo local: tu perfil se ve solo en esta PC. Entrá con Google para que tus amigos te encuentren; lo que hiciste acá pasa a tu cuenta.</span>
            <a className="btn btn--small" href="/entrar?cambiar=1">
              Entrar con Google
            </a>
          </p>
        )}
        {!profile.isMe && !profile.canSee && (
          <div className="pp-locked" role="status">
            {profile.blockedByMe
              ? "Bloqueaste a esta cuenta: no ve tu perfil ni vos el suyo. Podés desbloquearla desde ⋯."
              : profile.requested
                ? "Le mandaste una solicitud. Cuando la acepte vas a ver sus favoritos y sus carpetas."
                : "Esta cuenta es privada. Seguila para ver sus favoritos, sus carpetas y a quién sigue."}
          </div>
        )}
        {profile.connections.length > 0 && (
          <div className="pp-links" aria-label="Cuentas vinculadas">
            {profile.connections.map((c) => (
              <a
                key={c.id}
                className="pp-link"
                data-service={c.id}
                href={c.url ?? undefined}
                target="_blank"
                rel="noopener noreferrer"
                title={`${SERVICE_NAME[c.id]}: ${c.name}`}
              >
                {c.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={c.avatarUrl} alt="" width={22} height={22} referrerPolicy="no-referrer" />
                ) : (
                  <span className="pp-link__mark" aria-hidden="true">{c.id === "steam" ? "S" : "D"}</span>
                )}
                <span className="pp-link__text">
                  <small>{SERVICE_NAME[c.id]}</small>
                  {c.name}
                </span>
              </a>
            ))}
          </div>
        )}
      </div>
      {profile.isMe && (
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
              await onReload();
              toast.info("Foto de perfil actualizada");
            } catch (err) {
              toast.error(`No se pudo cambiar la foto: ${errorMessage(err)}`);
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
      <FollowListModal
        open={list !== null}
        profileId={profile.id}
        isMe={profile.isMe}
        initial={list ?? "followers"}
        onTab={setList}
        onClose={() => setList(null)}
        onChanged={() => void onReload()}
      />
      {profile.isMe && <RequestsModal open={requests} onClose={() => setRequests(false)} onChanged={() => void onReload()} />}
      {profile.isMe && <LookEditor part={lookOpen} profile={profile} onClose={() => setLookOpen(null)} onChanged={onChanged} />}
    </article>
  );
}

/** The two parts of a profile's look: the banner (the whole card) and the background around the card. */
type LookPart = "banner" | "background";

/** An image (over its color, which shows while it loads), a color alone, or nothing: the app's own look. A video is drawn by its own element. */
function lookStyle(url: string | null, color: string | null, video = false): CSSProperties | undefined {
  if (!url && !color) return undefined;
  return {
    backgroundColor: color ?? undefined,
    backgroundImage: url && !video ? `url("${url}")` : "none",
  };
}

/** Marks a part with a look of its own, and its tone (light or dark text on top). */
function lookAttrs(url: string | null, color: string | null, tone: Tone | null): { "data-look"?: string; "data-tone"?: string; "data-image"?: string } {
  if (!url && !color) return {};
  return { "data-look": "custom", "data-tone": tone ?? undefined, "data-image": url ? "true" : undefined };
}

const LOOK_UI: Record<
  LookPart,
  { title: string; path: string; colors: string[]; colorLabel: string; maxSide: number; recommendedWidth: number; imageHint: string; resetHint: string }
> = {
  banner: {
    title: "Cambiar banner",
    path: "/api/profile/banner",
    colors: ["#1f2937", "#475569", "#2563eb", "#0d9488", "#16a34a", "#ca8a04", "#ea580c", "#dc2626", "#db2777", "#7c3aed"],
    colorLabel: "Color del banner",
    maxSide: 1600,
    recommendedWidth: 1200,
    imageHint:
      "Cubre toda la tarjeta del perfil, detrás de la foto y del texto. Mejor una imagen apaisada (por ejemplo 1600 × 900): se recorta para llenarla. Hasta 5 MB. También podés poner un video MP4 o WebM (hasta 20 segundos, sin sonido, en bucle); los GIF se ven animados pero con poca calidad.",
    resetHint: "Predeterminado",
  },
  background: {
    title: "Cambiar fondo",
    path: "/api/profile/background",
    colors: ["#0b0b0f", "#1f2937", "#1e3a8a", "#134e4a", "#14532d", "#713f12", "#7f1d1d", "#831843", "#4c1d95", "#e2e8f0"],
    colorLabel: "Color del fondo",
    maxSide: 2560,
    recommendedWidth: 1920,
    imageHint:
      "Llena el espacio alrededor del perfil y queda quieta al desplazarte. Para que no se vea borrosa tiene que medir 1920 × 1080 o más. Hasta 5 MB. También podés poner un video MP4 o WebM (hasta 20 segundos, sin sonido, en bucle): a igual peso se ve mucho mejor que un GIF.",
    resetHint: "Predeterminado (el del tema)",
  },
};

/** A small picture of the profile: the background with the card (and its banner) on it. */
function LookPreview({ profile }: { profile: PublicProfileDTO }) {
  return (
    <div className="look-preview" style={lookStyle(profile.backgroundUrl, profile.backgroundColor, profile.backgroundVideo)} aria-label="Vista previa del perfil" role="img">
      {profile.backgroundUrl && profile.backgroundVideo && <LookVideo url={profile.backgroundUrl} />}
      <div className="look-preview__card" style={lookStyle(profile.bannerUrl, profile.bannerColor, profile.bannerVideo)}>
        {profile.bannerUrl && profile.bannerVideo && <LookVideo url={profile.bannerUrl} />}
        <span className="look-preview__photo" />
        <span className="look-preview__line" />
        <span className="look-preview__line look-preview__line--short" />
      </div>
    </div>
  );
}

/**
 * Your banner or your background: an image, a color, or both (the color shows while the image
 * loads). The text over them turns light or dark by itself so it always reads well.
 */
function LookEditor({ part, profile, onClose, onChanged }: { part: LookPart | null; profile: PublicProfileDTO; onClose: () => void; onChanged: (p: PublicProfileDTO) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const shown: LookPart = part ?? "banner";
  const ui = LOOK_UI[shown];
  const url = shown === "banner" ? profile.bannerUrl : profile.backgroundUrl;
  const isVideo = shown === "banner" ? profile.bannerVideo : profile.backgroundVideo;
  const color = shown === "banner" ? profile.bannerColor : profile.backgroundColor;
  type Look = Partial<Pick<PublicProfileDTO, "bannerUrl" | "bannerColor" | "bannerVideo" | "backgroundUrl" | "backgroundColor" | "backgroundVideo">>;
  // A picture smaller than what the place needs: it asks before using it (it would look blurry).
  const [small, setSmall] = useState<{ file: File; width: number; height: number; video: boolean } | null>(null);

  const apply = async (what: string, call: () => Promise<Look>) => {
    setBusy(true);
    try {
      onChanged({ ...profile, ...(await call()) });
    } catch (e) {
      toast.error(`No se pudo ${what}: ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const send = (file: File, video: boolean) =>
    apply(video ? "cambiar el video" : "cambiar la imagen", async () => {
      if (video) return api<Look>(ui.path, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
      const blob = await prepareCover(file, ui.maxSide, { maxBytes: PROFILE_FILE_MAX_BYTES, what: shown === "banner" ? "La imagen del banner" : "La imagen del fondo" });
      return api<Look>(ui.path, { method: "PUT", headers: { "Content-Type": blob.type || file.type }, body: blob });
    });
  const pick = async (chosen: File) => {
    const file = withVideoType(chosen);
    setSmall(null);
    let info;
    try {
      info = await inspectLookFile(file);
    } catch (e) {
      toast.error(errorMessage(e));
      return;
    }
    if (info.width < ui.recommendedWidth) setSmall({ file, ...info });
    else await send(file, info.video);
  };
  const setColor = (c: string | null) => apply("cambiar el color", () => api<Look>(ui.path, { method: "PATCH", json: { color: c } }));

  return (
    <Modal
      open={part !== null}
      title={ui.title}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn--primary" onClick={onClose} disabled={busy}>
          Listo
        </button>
      }
    >
      <LookPreview profile={profile} />
      <h3 className="pp-sub">Imagen</h3>
      <div className="banner-row">
        <button type="button" className="btn btn--small" disabled={busy} onClick={() => fileInput.current?.click()}>
          {url ? "Cambiar imagen o video…" : "Subir imagen o video…"}
        </button>
        {url && (
          <button type="button" className="btn btn--small" disabled={busy} onClick={() => void apply("quitar la imagen", () => api<Look>(ui.path, { method: "DELETE" }))}>
            {isVideo ? "Quitar video" : "Quitar imagen"}
          </button>
        )}
        <small className="field__hint field__hint--left">{ui.imageHint}</small>
      </div>
      {small && (
        <div className="notice notice--warn" role="alert">
          <p>
            {small.video ? "Tu video" : "Tu imagen"} mide {small.width} × {small.height} píxeles. {shown === "background" ? "Para el fondo" : "Para el banner"} conviene que mida al menos {ui.recommendedWidth} de ancho: más chica, en una pantalla grande se ve borrosa o en bloques.
          </p>
          <div className="banner-row">
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => { const f = small; setSmall(null); void send(f.file, f.video); }}>
              Usarla igual
            </button>
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => { setSmall(null); fileInput.current?.click(); }}>
              Elegir otra…
            </button>
          </div>
        </div>
      )}
      <h3 className="pp-sub">Color</h3>
      <div className="banner-row banner-swatches" role="radiogroup" aria-label={ui.colorLabel}>
        {ui.colors.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={color === c}
            className="banner-swatch"
            data-selected={color === c}
            style={{ background: c }}
            title={c}
            disabled={busy}
            onClick={() => void setColor(c)}
          />
        ))}
        <label className="banner-custom" title="Otro color">
          <input type="color" value={color ?? "#888888"} disabled={busy} onChange={(e) => void setColor(e.target.value)} aria-label="Elegir otro color" />
          Otro…
        </label>
        <button type="button" className="btn btn--small" disabled={busy || !color} onClick={() => void setColor(null)}>
          {ui.resetHint}
        </button>
      </div>
      {url && <p className="settings__note">Con imagen, el color se ve solo mientras carga.</p>}
      <p className="settings__note">Las letras se ponen claras u oscuras solas, según la imagen o el color, para que se lean bien. Lo ven todos los que ven tu perfil.</p>
      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,.mp4,.webm"
        className="visually-hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          void pick(file);
        }}
      />
    </Modal>
  );
}

/** Someone else's profile: follow (or ask to), answer their request, report, block; the administrator suspends. */
function OtherActions({ profile, onChanged, onReload }: { profile: PublicProfileDTO; onChanged: (p: PublicProfileDTO) => void; onReload: () => Promise<void> }) {
  const { session } = useWorkspace();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"unfollow" | "block" | "suspend" | null>(null);
  const [reporting, setReporting] = useState(false);

  const call = async (path: string, method: string, done?: string) => {
    setBusy(true);
    try {
      const r = await api<PublicProfileDTO | undefined>(path, { method });
      if (r && typeof r === "object" && "id" in r) onChanged(r);
      else await onReload();
      if (done) toast.info(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const follow = () => call(`/api/people/${profile.id}/follow`, "POST", profile.private ? "Solicitud enviada" : undefined);
  const unfollow = () => call(`/api/people/${profile.id}/follow`, "DELETE");

  return (
    <div className="pp-actions">
      {profile.requestsMe && (
        <>
          <button type="button" className="btn btn--small btn--primary" disabled={busy} onClick={() => void call(`/api/follow-requests/${profile.id}`, "POST", "Solicitud aceptada")}>
            Aceptar solicitud
          </button>
          <button type="button" className="btn btn--small" disabled={busy} onClick={() => void call(`/api/follow-requests/${profile.id}`, "DELETE")}>
            Rechazar
          </button>
        </>
      )}
      {!profile.blockedByMe &&
        (profile.iFollow ? (
          <button
            type="button"
            className="btn btn--small pp-follow pp-follow--on"
            disabled={busy}
            title="Dejar de seguir"
            onClick={() => (profile.private ? setConfirm("unfollow") : void unfollow())}
          >
            Siguiendo
          </button>
        ) : profile.requested ? (
          <button type="button" className="btn btn--small pp-follow" disabled={busy} title="Cancelar la solicitud" onClick={() => void unfollow()}>
            Solicitado
          </button>
        ) : (
          <button type="button" className="btn btn--small btn--primary pp-follow" disabled={busy} onClick={() => void follow()}>
            {profile.followsMe ? "Seguir también" : "Seguir"}
          </button>
        ))}
      <Menu
        label="Más opciones"
        items={[
          { label: "Reportar…", onSelect: () => setReporting(true), hidden: profile.blockedByMe },
          { label: "Bloquear…", onSelect: () => setConfirm("block"), danger: true, hidden: profile.blockedByMe },
          { label: "Desbloquear", onSelect: () => void call(`/api/people/${profile.id}/block`, "DELETE", "Cuenta desbloqueada"), hidden: !profile.blockedByMe },
          { label: "Suspender cuenta…", onSelect: () => setConfirm("suspend"), danger: true, separatorBefore: true, hidden: !session.isAdmin || profile.suspended !== false },
          {
            label: "Reactivar cuenta",
            onSelect: () => void call(`/api/admin/users/${profile.id}/suspend`, "DELETE", "Cuenta reactivada"),
            separatorBefore: true,
            hidden: !session.isAdmin || !profile.suspended,
          },
        ]}
      />
      <ConfirmModal
        open={confirm === "unfollow"}
        title={`¿Dejar de seguir a ${profile.displayName}?`}
        confirmText="Dejar de seguir"
        onClose={() => setConfirm(null)}
        onConfirm={unfollow}
      >
        Su perfil es privado: para volver a ver sus cosas vas a tener que mandarle otra solicitud.
      </ConfirmModal>
      <ConfirmModal
        open={confirm === "block"}
        title={`¿Bloquear a ${profile.displayName}?`}
        confirmText="Bloquear"
        danger
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          await api(`/api/people/${profile.id}/block`, { method: "POST" });
          toast.info("Cuenta bloqueada");
          await onReload();
        }}
      >
        No va a poder ver tu perfil, tus favoritos ni tus carpetas, ni comentar tus documentos, y dejan de seguirse entre ustedes. No se le avisa. Podés
        desbloquearla cuando quieras.
      </ConfirmModal>
      <ConfirmModal
        open={confirm === "suspend"}
        title={`¿Suspender la cuenta de ${profile.displayName}?`}
        confirmText="Suspender"
        danger
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          await api(`/api/admin/users/${profile.id}/suspend`, { method: "POST", json: {} });
          toast.info("Cuenta suspendida");
          await onReload();
        }}
      >
        No va a poder entrar y desaparece para los demás (perfil, comentarios, búsqueda). No se borra nada: podés reactivarla desde acá o desde Ajustes ›
        Administración.
      </ConfirmModal>
      <ReportDialog
        open={reporting}
        targetId={profile.id}
        name={profile.displayName}
        onClose={() => setReporting(false)}
        onBlocked={() => {
          void onReload();
          router.refresh();
        }}
      />
    </div>
  );
}
