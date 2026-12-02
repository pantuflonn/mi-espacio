import type { NextRequest } from "next/server";
import { lastSignIn, listAccounts, switchAccount } from "@/server/cloud/accounts";
import { json, readJson, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** The accounts of this PC (desktop app) and when the last «Entrar con Google» finished. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ accounts: listAccounts(user), lastSignIn: lastSignIn() });
});

/** `{ id }`: use that account of this PC from now on. */
export const POST = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = (await readJson(req)) as { id?: unknown };
  return json({ accounts: switchAccount(user, body?.id), lastSignIn: lastSignIn() });
});
