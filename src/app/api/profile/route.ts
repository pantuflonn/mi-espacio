import type { NextRequest } from "next/server";
import { badRequest, json, readJson, requireUser, route } from "@/server/http";
import { bioOf, setBio } from "@/server/people";
import { markProfileSetup, profileOf, setDisplayName } from "@/server/profile";
import { isPrivate, setPrivate, setUsername, usernameOf } from "@/server/social";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ ...profileOf(user), bio: bioOf(user), username: usernameOf(user), private: isPrivate(user.id) });
});

/**
 * `{ name }`: the name shown in the app and signed on comments in the editor; `{ bio }`: the
 * profile's bio; `{ username }`: the unique @username; `{ private }`: a private profile (only
 * followers the owner accepted see it).
 */
export const PATCH = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ name?: unknown; bio?: unknown; username?: unknown; private?: unknown; setup?: unknown }>(req);
  // The username first: if it's taken, nothing else changes.
  if (body.username !== undefined) setUsername(user, body.username);
  if (body.name !== undefined) setDisplayName(user, body.name);
  const bio = body.bio !== undefined ? setBio(user, body.bio) : bioOf(user);
  if (body.private !== undefined) setPrivate(user, body.private);
  // The first time: the name was chosen (the app stops asking).
  if (body.setup === true) {
    if (typeof body.name !== "string" || !body.name.trim()) throw badRequest("Elegí un nombre");
    markProfileSetup(user);
  }
  return json({ ...profileOf(user), bio, username: usernameOf(user), private: isPrivate(user.id) });
});
