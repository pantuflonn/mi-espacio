"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { FolderDTO, ProfileDTO, SessionDTO, SortMode, ThemePref } from "@/shared/types";
import { api } from "../api";

interface WorkspaceValue {
  session: SessionDTO;
  folders: FolderDTO[] | null;
  folderSort: SortMode;
  foldersError: string | null;
  reloadFolders(sort?: SortMode): Promise<void>;
  setFolders(f: FolderDTO[]): void;
  setProfile(p: ProfileDTO): void;
  setTheme(t: ThemePref): Promise<void>;
  /** Ajustes › Apariencia › «Barra superior transparente en el perfil»: applied at once, saved for the account. */
  setTopbarClear(on: boolean): Promise<void>;
  /** Ajustes › Apariencia: the profiles' videos stay still (true) or move (false, the usual). */
  setVideosStill(still: boolean): Promise<void>;
  /** After a change made elsewhere (a connection, a storage setting), so every page shows it. */
  updateSession(patch: Partial<SessionDTO>): void;
}

const Ctx = createContext<WorkspaceValue | null>(null);

export function useWorkspace(): WorkspaceValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useWorkspace fuera de WorkspaceProvider");
  return ctx;
}

/** Where this account's documents are: this PC's disk (local mode), a folder of the person's own computer (online, «Esta PC»), or Google Drive. */
export function placeOf(session: SessionDTO): "local" | "device" | "drive" {
  if (session.storageMode === "local") return "local";
  return session.storageWhere === "device" ? "device" : "drive";
}

/** Where documents are kept, in words: for messages like "Guardado en …". */
export function storageName(session: SessionDTO): string {
  return placeOf(session) === "drive" ? "Google Drive" : "esta PC";
}

/** Applies a theme to the page now (the cookie makes the next page load start in it too). */
export function applyTheme(theme: ThemePref) {
  document.documentElement.dataset.themePref = theme;
  document.cookie = `ws_theme=${theme}; path=/; max-age=${60 * 60 * 24 * 365 * 5}; samesite=lax`;
  // The open editor follows too (EditorProvider listens).
  window.dispatchEvent(new CustomEvent("mi-espacio:theme", { detail: theme }));
}

/** The folder list, profile and theme, shared by the sidebar, Home, the profile menu and Ajustes. */
export function WorkspaceProvider({ session: initial, children }: { session: SessionDTO; children: ReactNode }) {
  const [session, setSession] = useState(initial);
  const [folders, setFolders] = useState<FolderDTO[] | null>(null);
  const [folderSort, setSort] = useState<SortMode>("manual");
  const [foldersError, setError] = useState<string | null>(null);
  const reloadFolders = useCallback(async (sort?: SortMode) => {
    try {
      const r = await api<{ sort: SortMode; folders: FolderDTO[] }>(`/api/folders${sort ? `?sort=${sort}` : ""}`);
      setFolders(r.folders);
      setSort(r.sort);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error");
    }
  }, []);
  useEffect(() => {
    void reloadFolders();
  }, [reloadFolders]);
  // The theme saved for the account wins over this browser's cookie (another device changed it).
  useEffect(() => {
    if (document.documentElement.dataset.themePref !== initial.theme) applyTheme(initial.theme);
  }, [initial.theme]);
  const setProfile = useCallback((profile: ProfileDTO) => setSession((s) => ({ ...s, profile })), []);
  const setTheme = useCallback(async (theme: ThemePref) => {
    applyTheme(theme);
    setSession((s) => ({ ...s, theme }));
    await api("/api/preferences", { method: "PUT", json: { theme } });
  }, []);
  const setTopbarClear = useCallback(async (on: boolean) => {
    setSession((s) => ({ ...s, profileTopbarClear: on }));
    try {
      await api("/api/preferences", { method: "PUT", json: { profileTopbarClear: on } });
    } catch (e) {
      setSession((s) => ({ ...s, profileTopbarClear: !on }));
      throw e;
    }
  }, []);
  const setVideosStill = useCallback(async (still: boolean) => {
    setSession((s) => ({ ...s, profileVideosStill: still }));
    try {
      await api("/api/preferences", { method: "PUT", json: { profileVideosStill: still } });
    } catch (e) {
      setSession((s) => ({ ...s, profileVideosStill: !still }));
      throw e;
    }
  }, []);
  const updateSession = useCallback((patch: Partial<SessionDTO>) => setSession((s) => ({ ...s, ...patch })), []);
  const value = useMemo(
    () => ({ session, folders, folderSort, foldersError, reloadFolders, setFolders, setProfile, setTheme, setTopbarClear, setVideosStill, updateSession }),
    [session, folders, folderSort, foldersError, reloadFolders, setProfile, setTheme, setTopbarClear, setVideosStill, updateSession],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
