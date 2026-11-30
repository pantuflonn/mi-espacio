import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { blockedPeople } from "@/server/people";

export const runtime = "nodejs";

/** The accounts you blocked (Ajustes › Privacidad). */
export const GET = route(async (req: NextRequest) => json(blockedPeople(requireUser(req))));
