import type { NextRequest } from "next/server";
import { coverHandlers } from "@/server/cover-routes";

export const runtime = "nodejs";

const h = coverHandlers("folder");
export const GET = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => h.GET(req, ctx);
export const PUT = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => h.PUT(req, ctx);
export const DELETE = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => h.DELETE(req, ctx);
