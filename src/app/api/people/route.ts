import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { searchPeople } from "@/server/people";

export const runtime = "nodejs";

/** People with an account here, by name. */
export const GET = route(async (req: NextRequest) => json(searchPeople(requireUser(req), req.nextUrl.searchParams.get("q") ?? "")));
