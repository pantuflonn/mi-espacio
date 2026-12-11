import type { NextRequest } from "next/server";
import { cloudInbox } from "@/server/cloud/inbox";
import { HttpError, json, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** The inbox: new followers, requests to follow, comments on your documents and answers to yours. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  try {
    return json(await cloudInbox(user));
  } catch (e) {
    // Asked every little while: without internet it just waits for the next time (no error in the log).
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, "offline", "No se pudo leer la bandeja de entrada (¿sin conexión?)");
  }
});
