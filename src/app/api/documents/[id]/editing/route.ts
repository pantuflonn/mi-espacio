import type { NextRequest } from "next/server";
import { badRequest, json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { heartbeat, markOpened, releaseEditing } from "@/server/workspace";

export const runtime = "nodejs";

type Body = { session?: unknown; label?: unknown; takeOver?: unknown };

function session(body: Body): string {
  if (typeof body.session !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(body.session)) throw badRequest("Sesión de edición inválida");
  return body.session;
}

/** Opening in the editor: marks it recent and reports whether another session is editing it. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<Body>(req);
  return json(markOpened(user, (await params).id, session(body), typeof body.label === "string" ? body.label : "otra pestaña", body.takeOver === true));
});

/** Heartbeat while the editor is open. */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<Body>(req);
  return json(heartbeat(user, (await params).id, session(body)));
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<Body>(req);
  releaseEditing(user, (await params).id, session(body));
  return json({ ok: true });
});
