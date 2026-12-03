"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { DocumentDTO, FolderDTO, PersonDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { DocCard, FolderCard } from "../components/Cards";
import { useCoverPicker } from "../components/useCoverPicker";
import { useWorkspace } from "../components/Workspace";
import { PeopleList } from "./ProfileView";

interface Result {
  folders: FolderDTO[];
  documents: DocumentDTO[];
  contentSearch: "done" | "unavailable" | "skipped";
}

export function SearchView() {
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const { reloadFolders, session } = useWorkspace();
  const [content, setContent] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [people, setPeople] = useState<PersonDTO[]>([]);

  const run = useCallback(async () => {
    if (!q.trim()) {
      setResult(null);
      return;
    }
    setLoading(true);
    try {
      // People with an account here (only when accounts are on: in local mode there is just you).
      const who = session.account ? api<PersonDTO[]>(`/api/people?q=${encodeURIComponent(q)}`).catch(() => []) : Promise.resolve([]);
      setResult(await api<Result>(`/api/search?q=${encodeURIComponent(q)}${content ? "&content=1" : ""}`));
      setPeople((await who).filter((p) => !p.isMe));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [q, content, session.account]);
  useEffect(() => {
    void run();
  }, [run]);
  const cover = useCoverPicker(() => {
    void run();
    void reloadFolders();
  });

  return (
    <div className="page">
      <div className="crumbs"><Link href="/">← Inicio</Link></div>
      <div className="section__head">
        <h1>{q ? `Resultados para “${q}”` : "Buscar"}</h1>
        {session.storageMode !== "local" && session.storageWhere !== "device" && (
          <label className="section__tools" style={{ gap: 6 }}>
            <input type="checkbox" checked={content} onChange={(e) => setContent(e.target.checked)} />
            Buscar también dentro de los documentos
          </label>
        )}
      </div>
      {!q && <p>Escribí en la barra de búsqueda de arriba.</p>}
      {error && <div className="notice notice--error">{error}</div>}
      {loading && <p>Buscando…</p>}
      {result && !loading && (
        <>
          {result.folders.length > 0 && (
            <section className="section">
              <h2>Carpetas</h2>
              <div className="grid">
                {result.folders.map((f) => (
                  <FolderCard key={f.id} folder={f} onChanged={() => void run()} onPickCover={cover.pick} showPath />
                ))}
              </div>
            </section>
          )}
          {people.length > 0 && (
            <section className="section">
              <h2>Personas</h2>
              <PeopleList people={people} />
            </section>
          )}
          <section className="section">
            <h2>Documentos</h2>
            {result.documents.length === 0 ? (
              <div className="empty">No se encontraron documentos{content ? "" : " por nombre"}.</div>
            ) : (
              <div className="grid">
                {result.documents.map((d) => (
                  <DocCard key={d.id} doc={d} onChanged={() => void run()} onPickCover={cover.pick} showFolder />
                ))}
              </div>
            )}
          </section>
        </>
      )}
      {cover.element}
    </div>
  );
}
