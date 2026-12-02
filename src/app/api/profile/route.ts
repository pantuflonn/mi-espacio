import type { NextRequest } from "next/server";
import { cloudPeople, cloudSetUsername, pushCloudProfileOrLater } from "@/server/cloud/people";
import { badRequest, json, readJson, requireUser, route } from "@/server/http";
import { bioOf, setBio } from "@/server/people";
import { markProfileSetup, profileOf, setDisplayName } from "@/server/profile";
import { checkUsername, isPrivate, setPrivate, setUsername, usernameOf } from "@/server/social";
import { getPreference } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ ...profileOf(user), bio: bioOf(user), username: usernameOf(user), private: isPrivate(user.id) });
});

/**
 * `{ name }`: the name shown in the app and signed on comments in the editor; `{ bio }`: the
 * profile's bio; `{ username }`: the unique @username; `{ private }`: a private profile (only
 * followers the owner accepted see it). With the Google account of the desktop app, the profile
 * others see lives in the cloud too: the @username is checked there first (it is unique among
 * everyone) and the rest goes up after saving here (without internet, next time).
 */
export const PATCH = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ name?: unknown; bio?: unknown; username?: unknown; private?: unknown; setup?: unknown }>(req);
  const cloud = cloudPeople(user);
  // The username first: if it's taken (here or in the cloud), nothing else changes.
  if (body.username !== undefined) {
    const name = checkUsername(user, body.username);
    if (cloud && name !== (getPreference(user, "cloud.username") ?? usernameOf(user))) await cloudSetUsername(user, name);
    setUsername(user, name);
  }
  if (body.setup === true && (typeof body.name !== "string" || !body.name.trim())) throw badRequest("Elegí un nombre");
  if (body.name !== undefined) setDisplayName(user, body.name);
  const bio = body.bio !== undefined ? setBio(user, body.bio) : bioOf(user);
  if (body.private !== undefined) setPrivate(user, body.private);
  // The first time: the name was chosen (the app stops asking).
  if (body.setup === true) markProfileSetup(user);
  if (cloud && (body.name !== undefined || body.bio !== undefined || body.private !== undefined || body.setup === true)) await pushCloudProfileOrLater(user);
  return json({ ...profileOf(user), bio, username: usernameOf(user), private: isPrivate(user.id) });
});
