import { redirect } from "next/navigation";
import { CloudEntrance } from "@/client/views/CloudEntrance";
import { lastSignIn, listAccounts } from "@/server/cloud/accounts";
import { isGuest, mustSignIn } from "@/server/cloud/gate";
import { serverUser } from "@/server/server-user";

export const dynamic = "force-dynamic";

/**
 * The desktop app's entrance: Miiseik is used with a Google account. Shown until the person enters
 * (the session then stays on this PC: closing the app or restarting the PC doesn't ask again), and
 * for «Cambiar de cuenta» (`?cambiar=1`): the other accounts of this PC, or another Google account.
 */
export default async function EntrarPage({ searchParams }: { searchParams: Promise<{ error?: string; cambiar?: string }> }) {
  const user = await serverUser();
  if (!user) redirect("/login");
  const { error, cambiar } = await searchParams;
  const switching = cambiar === "1" && !mustSignIn(user.id);
  if (!mustSignIn(user.id) && !switching) redirect("/");
  return (
    <CloudEntrance
      error={typeof error === "string" ? error.slice(0, 300) : null}
      switching={switching}
      accounts={listAccounts(user)}
      lastSignIn={lastSignIn()}
      guest={isGuest(user.id)}
    />
  );
}
