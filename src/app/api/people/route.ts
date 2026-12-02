import type { NextRequest } from "next/server";
import { cloudPeople, searchCloudPeople } from "@/server/cloud/people";
import { json, requireUser, route } from "@/server/http";
import { searchPeople } from "@/server/people";

export const runtime = "nodejs";

/** People by name or @username: everyone with Miiseik (the cloud) once the person entered with Google; else the accounts here. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return json(cloudPeople(user) ? await searchCloudPeople(user, q) : searchPeople(user, q));
});
