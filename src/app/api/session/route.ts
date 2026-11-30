import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { sessionDTO } from "@/server/server-user";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => json(sessionDTO(requireUser(req))));
