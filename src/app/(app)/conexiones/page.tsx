import { redirect } from "next/navigation";

type Query = Promise<Record<string, string | string[] | undefined>>;

/**
 * Conexiones lives in Ajustes › Conexiones (a window over the page, settingsNav.tsx). Connecting a
 * service still comes back here (`?conectado=drive`, `?error=…`): it opens that section over Inicio
 * with the same query, so the result shows.
 */
export default async function ConnectionsPage({ searchParams }: { searchParams: Query }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) if (typeof v === "string") q.set(k, v);
  q.set("ajustes", "conexiones");
  redirect(`/?${q.toString()}`);
}
