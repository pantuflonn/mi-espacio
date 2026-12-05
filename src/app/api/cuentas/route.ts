import type { NextRequest } from "next/server";
import { lastSignIn, listAccounts, switchAccount } from "@/server/cloud/accounts";
import { json, readJson, requireUser, route } from "@/server/http";
import { enterLocalMode } from "@/server/modo-local";

export const runtime = "nodejs";

/** The accounts of this PC (desktop app) and when the last «Entrar con Google» finished. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ accounts: listAccounts(user), lastSignIn: lastSignIn() });
});

/** `{ id }`: use that account of this PC from now on. `{ local: true }`: modo local (without an account). */
export const POST = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = (await readJson(req)) as { id?: unknown; local?: unknown };
  if (body?.local === true) {
    const guest = enterLocalMode();
    return json({ accounts: listAccounts(guest), lastSignIn: lastSignIn() });
  }
  return json({ accounts: switchAccount(user, body?.id), lastSignIn: lastSignIn() });
});
