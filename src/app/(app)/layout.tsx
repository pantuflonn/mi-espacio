import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/client/components/AppShell";
import { mustSignIn } from "@/server/cloud/gate";
import { serverUser, sessionDTO } from "@/server/server-user";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await serverUser();
  if (!user) redirect("/login");
  // The desktop app is used with a Google account: the first time, only the entrance.
  if (mustSignIn(user.id)) redirect("/entrar");
  return (
    <Suspense>
      <AppShell session={sessionDTO(user)}>{children}</AppShell>
    </Suspense>
  );
}
