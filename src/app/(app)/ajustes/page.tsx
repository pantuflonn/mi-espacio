import { redirect } from "next/navigation";

type Query = Promise<Record<string, string | string[] | undefined>>;

/** Ajustes is a window over the page you are on (`?ajustes=`, settingsNav.tsx): the old address opens it over Inicio, keeping its query (`social_error`…). */
export default async function SettingsPage({ searchParams }: { searchParams: Query }) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) if (typeof v === "string") q.set(k, v);
  if (!q.get("ajustes")) q.set("ajustes", "cuenta");
  redirect(`/?${q.toString()}`);
}
