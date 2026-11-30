import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { enableGoogleLogin } from "@/server/setup";

export const runtime = "nodejs";

/** Turns on signing in with Google on this PC (Ajustes › Administración); the app restarts to apply it. */
export const PUT = route(async (req: NextRequest) => json(enableGoogleLogin(req, requireUser(req))));
