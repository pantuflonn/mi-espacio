import { redirect } from "next/navigation";
import { CloudEntrance } from "@/client/views/CloudEntrance";
import { mustSignIn } from "@/server/cloud/gate";
import { serverUser } from "@/server/server-user";

export const dynamic = "force-dynamic";

/**
 * The desktop app's entrance: Miiseik is used with a Google account. Shown only until the person
 * enters; the session then stays on this PC (closing the app or restarting the PC doesn't ask again).
 */
export default async function EntrarPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const user = await serverUser();
  if (!user) redirect("/login");
  if (!mustSignIn(user.id)) redirect("/");
  const { error } = await searchParams;
  return <CloudEntrance error={typeof error === "string" ? error.slice(0, 300) : null} />;
}
