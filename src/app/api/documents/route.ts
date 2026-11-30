import type { NextRequest } from "next/server";
import { json, workspaceUser, route } from "@/server/http";
import { allDocuments } from "@/server/workspace";

export const runtime = "nodejs";

/** All your documents (folder and name), to choose from. */
export const GET = route(async (req: NextRequest) => json(allDocuments(workspaceUser(req))));
