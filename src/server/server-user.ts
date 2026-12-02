import { cookies } from "next/headers";
import { config, configProblems, googleConfigured, loginMode } from "./config";
import { grantInfo } from "./google/oauth";
import { resumePending, saveAllOn } from "./mirror";
import { isDesktop } from "./escritorio";
import { SESSION_COOKIE, isAdmin, isRealAccount, localUser, userForSession, type User } from "./session";
import { usernameOf } from "./social";
import { storageWhere } from "./storage-choice";
import type { SessionDTO } from "@/shared/types";
import { profileOf, profileSetupDone, sidebarAutoHideOf, themeOf } from "./profile";

/** The signed-in user for a server component (pages and layouts), or null. */
export async function serverUser(): Promise<User | null> {
  if (configProblems().length > 0) return null;
  if (loginMode() === "none") return localUser();
  const store = await cookies();
  return userForSession(store.get(SESSION_COOKIE)?.value);
}

export function sessionDTO(user: User): SessionDTO {
  const local = config.storageMode === "local";
  resumePending(user.id);
  return {
    user,
    storageMode: config.storageMode,
    storageWhere: storageWhere(user.id),
    // In local mode the documents are on this PC; Drive is an optional connection for copies.
    drive: grantInfo(user.id, "drive"),
    gmail: grantInfo(user.id, "gmail"),
    autosaveMs: config.autosaveMs,
    editorEmbed: config.editorEmbed,
    profile: profileOf(user),
    theme: themeOf(user),
    sidebarAutoHide: sidebarAutoHideOf(user),
    login: loginMode(),
    account: loginMode() === "google" || isRealAccount(user),
    desktop: isDesktop(),
    isAdmin: isAdmin(user),
    username: usernameOf(user),
    googleConfigured: googleConfigured(),
    driveSaveAll: local && saveAllOn(user.id),
    profileSetup: loginMode() !== "google" || profileSetupDone(user),
  };
}
