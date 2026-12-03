import { redirect } from "next/navigation";
import { PinLock } from "@/client/views/PinLock";
import { mustSignIn } from "@/server/cloud/gate";
import { cloudEnabled } from "@/server/cloud/config";
import { listAccounts } from "@/server/cloud/accounts";
import { pinLocked } from "@/server/pin";
import { profileOf } from "@/server/profile";
import { serverUser } from "@/server/server-user";

export const dynamic = "force-dynamic";

/**
 * Ajustes › Seguridad › PIN: what the app shows when it opens, until the PIN is typed. Nothing of the
 * account is shown here but its name and photo. «¿Olvidaste tu PIN?» enters again with Google.
 */
export default async function BloqueoPage() {
  const user = await serverUser();
  if (!user) redirect("/login");
  if (mustSignIn(user.id)) redirect("/entrar");
  if (!pinLocked(user.id)) redirect("/");
  const profile = profileOf(user);
  return <PinLock name={profile.displayName} avatarUrl={profile.avatarUrl} canForget={cloudEnabled()} otherAccounts={listAccounts(user).length > 1} />;
}
