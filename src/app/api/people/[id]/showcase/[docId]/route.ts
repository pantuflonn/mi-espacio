import type { NextRequest } from "next/server";
import { cloudPeople, cloudShowcaseMeta, isCloudId } from "@/server/cloud/people";
import { json, requireUser, route } from "@/server/http";
import { showcaseMeta } from "@/server/people";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; docId: string }> };

export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { id, docId } = await params;
  return json(isCloudId(id) && cloudPeople(viewer) ? await cloudShowcaseMeta(viewer, id, docId) : showcaseMeta(viewer, id, docId));
});
