import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { publishedState } from "@/server/published";

export const runtime = "nodejs";

/** Online, documents on your PC: what your profile shows now (folders, document copies, Favoritos). */
export const GET = route(async (req: NextRequest) => json(publishedState(requireUser(req))));
