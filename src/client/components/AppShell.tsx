"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { APP_NAME } from "@/shared/brand";
import type { PersonDTO, SessionDTO } from "@/shared/types";
import { api } from "../api";
import { EditorProvider, useEditor } from "../editor/EditorProvider";
import { sync, useSyncStates } from "../editor/sync";
import { DeviceGate } from "./DeviceGate";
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

function Frame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { session } = useWorkspace();
  // The document page and a showcase document being read use the whole width.
  const inEditor = pathname.startsWith("/documento/") || /^\/perfil\/[^/]+\/leer\//.test(pathname);
  useEffect(() => sync.start(), []);
  // Ajustes › Apariencia › Barra lateral «Se oculta sola»: hidden at the left edge until the mouse gets there.
  const classes = ["shell", inEditor && "shell--editor", session.sidebarAutoHide && "shell--autohide"].filter(Boolean).join(" ");
  return (
    <div className={classes}>
      <TopBar />
      <Sidebar />
      <main className="main" id="contenido">{children}</main>
    </div>
  );
}

function TopBar() {
  const router = useRouter();
  const params = useSearchParams();
  const pathname = usePathname();
  const { session } = useWorkspace();
  const [q, setQ] = useState(pathname === "/buscar" ? (params.get("q") ?? "") : "");
  // With accounts on, people show up as you type (by name or @username).
  const withPeople = session.login === "google";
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
      <Link href="/" className="topbar__brand">{APP_NAME}</Link>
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
        <GlobalSyncStatus />
        <ProfileButton />
      </div>
    </header>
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

function Sidebar() {
  const pathname = usePathname();
  const { folders, session } = useWorkspace();
  const { active } = useEditor();
  const current = (href: string) => (pathname === href ? "page" : undefined);
  return (
    <aside className="sidebar" aria-label="Navegación">
      <nav className="side-main">
        <Link href="/" aria-current={current("/")}>Inicio</Link>
        <Link href="/perfil" aria-current={current("/perfil")}>Perfil</Link>
        <Link href="/conexiones" aria-current={current("/conexiones")}>Conexiones</Link>
        <Link href="/ajustes" aria-current={current("/ajustes")}>Ajustes</Link>
        {active && active.phase !== "checking" && !active.readOnly && !pathname.startsWith("/documento/") && (
          <Link href={`/documento/${active.docId}`} className="side-editing" title="Volver al documento abierto">
            ✎ {active.doc.title ?? "Documento abierto"}
          </Link>
        )}
      </nav>
      <h2>Carpetas</h2>
      <nav aria-label="Carpetas">
        {folders === null && <span className="side-item">Cargando…</span>}
        {folders?.length === 0 && <span className="side-item" style={{ color: "var(--fg-muted)" }}>Sin carpetas</span>}
        {folders?.map((f) => (
          <Link key={f.id} href={`/carpeta/${f.id}`} aria-current={current(`/carpeta/${f.id}`)} title={f.name}>
            {f.name}
          </Link>
        ))}
      </nav>
      {session.storageMode === "local" && (
        <p className="sidebar__note">{session.driveSaveAll ? "Tus documentos se guardan en esta PC y en Google Drive." : "Tus documentos se guardan en esta PC."}</p>
      )}
      {session.storageWhere === "device" && <p className="sidebar__note">Tus documentos se guardan en esta PC.</p>}
    </aside>
  );
}
