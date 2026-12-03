import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/client/components/AppShell";
import { mustSignIn } from "@/server/cloud/gate";
import { syncCloudProfile } from "@/server/cloud/people";
import { publishPending } from "@/server/cloud/publish";
import { pcStart } from "@/server/pc-folder";
import { pinLocked } from "@/server/pin";
import { serverUser, sessionDTO } from "@/server/server-user";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await serverUser();
  if (!user) redirect("/login");
  // The desktop app is used with a Google account: the first time, only the entrance.
  if (mustSignIn(user.id)) redirect("/entrar");
  // Ajustes › Seguridad › PIN: asked each time the app opens.
  if (pinLocked(user.id)) redirect("/bloqueo");
  // A profile change that couldn't go up to the cloud (no internet), or images never uploaded: now, in the background.
  void syncCloudProfile(user).catch(() => undefined);
  // Documentos › Miiseik documentos: made (or brought up to date) once per start of the app.
  pcStart(user);
  // What is shown on the profile, to the cloud (if it never went or didn't go for lack of connection).
  publishPending(user);
  return (
    <Suspense>
      <AppShell session={sessionDTO(user)}>{children}</AppShell>
    </Suspense>
  );
}
