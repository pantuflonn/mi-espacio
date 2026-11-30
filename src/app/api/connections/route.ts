import type { NextRequest } from "next/server";
import { listConnections } from "@/server/connections/registry";
import { json, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** Every service the account can link, with its real state. */
export const GET = route(async (req: NextRequest) => json(listConnections(requireUser(req))));
