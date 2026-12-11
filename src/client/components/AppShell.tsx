"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { APP_NAME } from "@/shared/brand";
import type { PersonDTO, SessionDTO } from "@/shared/types";
import { api } from "../api";
import { EditorProvider, useEditor } from "../editor/EditorProvider";
import { sync, useSyncStates } from "../editor/sync";
import { SETTINGS_PARAM, settingsHref, withoutSettings, type SettingsSection } from "../settingsNav";
import { SettingsDialog } from "../views/SettingsView";
import { DeviceGate } from "./DeviceGate";
import { InboxButton } from "./Inbox";
import { PeopleList } from "./People";
import { ProfileButton } from "./Profile";
import { ProfileSetup } from "./ProfileSetup";
import { ToastProvider } from "./Toasts";
import { WorkspaceProvider, useWorkspace } from "./Workspace";

export function AppShell({ session, children }: { session: SessionDTO; children: ReactNode }) {
  return (
    <ToastProvider>
      <DeviceGate session={session}>
        <ProfileSetup session={session}>
          <WorkspaceProvider session={session}>
            <EditorHost>
              <Frame>{children}</Frame>
            </EditorHost>
          </WorkspaceProvider>
        </ProfileSetup>
      </DeviceGate>
    </ToastProvider>
  );
}

/** The editor bridge, signed with the profile's name (read when the editor starts). */
function EditorHost({ children }: { children: ReactNode }) {
  const { session } = useWorkspace();
  return (
    <EditorProvider authorName={session.profile.displayName} autosaveMs={session.autosaveMs} embed={session.editorEmbed}>
      {children}
    </EditorProvider>
  );
}

/**
 * The frame: the top bar (name, search, photo) and the page. No sidebar since 2-dic: Inicio is the
 * name at the top left, the folders are on Inicio, and Perfil, Ajustes and Conexiones are in the
 * photo's menu. Ajustes opens as a window over whatever page is showing (`?ajustes=`).
 */
function Frame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const router = useRouter();
  const { session } = useWorkspace();
  // The document page and a showcase document being read use the whole width.
  const inEditor = pathname.startsWith("/documento/") || /^\/perfil\/[^/]+\/leer\//.test(pathname);
  // Ajustes › Apariencia: on a profile (yours or someone else's) the background also covers the top bar.
  const clearTop = session.profileTopbarClear && /^\/perfil(\/[^/]+)?$/.test(pathname);
  useEffect(() => sync.start(), []);
  const settings = params.get(SETTINGS_PARAM);
  const openSection = useCallback((s: SettingsSection) => router.replace(settingsHref(pathname, params, s), { scroll: false }), [router, pathname, params]);
  const closeSettings = useCallback(() => router.replace(withoutSettings(pathname, params), { scroll: false }), [router, pathname, params]);
  const classes = ["shell", inEditor && "shell--editor", clearTop && "shell--clear-top"].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      <TopBar />
      <main className="main" id="contenido">{children}</main>
      {settings !== null && <SettingsDialog section={settings} onSection={openSection} onClose={closeSettings} />}
    </div>
  );
}

function TopBar() {
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const { session } = useWorkspace();
  const { active } = useEditor();
  const [q, setQ] = useState(pathname === "/buscar" ? (params.get("q") ?? "") : "");
  // With accounts on, people show up as you type (by name or @username).
  const withPeople = session.account;
  const [people, setPeople] = useState<PersonDTO[]>([]);
  const [suggest, setSuggest] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!withPeople) return;
    const term = q.trim();
    if (term.replace(/^@+/, "").length < 2) {
      setPeople([]);
      return;
    }
    const t = setTimeout(() => {
      api<PersonDTO[]>(`/api/people?q=${encodeURIComponent(term)}`)
        .then((list) => setPeople(list.filter((p) => !p.isMe).slice(0, 6)))
        .catch(() => setPeople([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q, withPeople]);
  useEffect(() => setSuggest(false), [pathname]);
  useEffect(() => {
    if (!suggest) return;
    const onDown = (e: MouseEvent) => {
      if (!form.current?.contains(e.target as Node)) setSuggest(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [suggest]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSuggest(false);
    if (q.trim()) router.push(`/buscar?q=${encodeURIComponent(q.trim())}`);
  };
  const what = withPeople ? "documentos, carpetas y personas" : "documentos y carpetas";
  return (
    <header className="topbar">
      <div className="topbar__brand-wrap">
        <BackButton />
        <Link href="/" className="topbar__brand">{APP_NAME}</Link>
      </div>
      <form className="topbar__search" role="search" onSubmit={submit} ref={form}>
        <label htmlFor="buscar" className="visually-hidden">Buscar {what}</label>
        <input
          id="buscar"
          type="search"
          placeholder={`Buscar ${what}…`}
          value={q}
          autoComplete="off"
          onChange={(e) => {
            setQ(e.target.value);
            setSuggest(true);
          }}
          onFocus={() => setSuggest(true)}
          onKeyDown={(e) => e.key === "Escape" && setSuggest(false)}
        />
        <button type="submit" className="btn">Buscar</button>
        {withPeople && suggest && people.length > 0 && q.trim() && (
          <div className="topbar__suggest" aria-label="Personas">
            <div className="topbar__suggest-head">Personas</div>
            <PeopleList people={people} onNavigate={() => setSuggest(false)} />
            <button type="submit" className="topbar__suggest-all">Buscar «{q.trim()}» en todo</button>
          </div>
        )}
      </form>
      <div className="topbar__right">
        {active && active.phase !== "checking" && !active.readOnly && !pathname.startsWith("/documento/") && (
          <Link href={`/documento/${active.docId}`} className="btn btn--small topbar__editing" title="Volver al documento abierto">
            ✎ <span>{active.doc.title ?? "Documento abierto"}</span>
          </Link>
        )}
        <GlobalSyncStatus />
        <InboxButton />
        <ProfileButton />
      </div>
    </header>
  );
}

/** Pages that are not "inside" the app: going back never lands on them. */
const OUTSIDE = /^\/(entrar|login|bloqueo|api)(\/|$)/;

interface NavigationLike {
  canGoBack?: boolean;
  currentEntry?: { index: number } | null;
  entries?: () => { url: string | null }[];
  addEventListener?: (type: string, fn: () => void) => void;
  removeEventListener?: (type: string, fn: () => void) => void;
}

/** Whether there is a page of the app to go back to (not the loading screen, the entrance or the PIN). */
function canGoBack(): boolean {
  const nav = (window as unknown as { navigation?: NavigationLike }).navigation;
  if (nav?.currentEntry && nav.entries) {
    const prev = nav.entries()[nav.currentEntry.index - 1];
    if (!prev?.url) return false;
    try {
      const u = new URL(prev.url);
      return u.origin === window.location.origin && !OUTSIDE.test(u.pathname);
    } catch {
      return false;
    }
  }
  return window.history.length > 1;
}

/**
 * «←» at the top left: back to the page before (a follower's profile → the list of followers it was
 * opened from, a folder → Inicio…), like a browser. In the desktop app the mouse's side buttons and
 * Alt+← / Alt+→ do the same (a browser already does it by itself).
 */
function BackButton() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const { session } = useWorkspace();
  const [can, setCan] = useState(false);
  const query = params.toString();
  useEffect(() => {
    setCan(canGoBack());
    const nav = (window as unknown as { navigation?: NavigationLike }).navigation;
    const update = () => setCan(canGoBack());
    nav?.addEventListener?.("currententrychange", update);
    return () => nav?.removeEventListener?.("currententrychange", update);
  }, [pathname, query]);
  useEffect(() => {
    if (!session.desktop) return;
    const back = () => canGoBack() && router.back();
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        back();
      } else if (e.button === 4) {
        e.preventDefault();
        router.forward();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        router.forward();
      }
    };
    window.addEventListener("mouseup", onMouse);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mouseup", onMouse);
      window.removeEventListener("keydown", onKey);
    };
  }, [router, session.desktop]);
  return (
    <button type="button" className="btn btn--icon topbar__back" disabled={!can} onClick={() => router.back()} aria-label="Atrás" title="Atrás (Alt+←)">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M19 12H5" />
        <path d="M12 19l-7-7 7-7" />
      </svg>
    </button>
  );
}

/** Whole-app sync state: anything not yet in Drive shows here, on every page. */
function GlobalSyncStatus() {
  const states = useSyncStates();
  const list = Object.values(states);
  const problem = list.find((s) => s.status === "error" || s.status === "auth" || s.status === "offline" || s.status === "retrying");
  const busy = list.filter((s) => s.status === "pending" || s.status === "saving").length;
  if (problem) {
    return (
      <span className="status" data-state={problem.status} title={problem.message}>
        <span className="status__dot" />
        {problem.status === "offline" ? "Sin conexión: cambios guardados localmente" : problem.status === "auth" ? "Sesión vencida: cambios pendientes" : "Cambios pendientes de sincronizar"}
      </span>
    );
  }
  if (busy) {
    return (
      <span className="status" data-state="saving">
        <span className="status__dot" />
        Sincronizando {busy} documento{busy > 1 ? "s" : ""}…
      </span>
    );
  }
  return null;
}
