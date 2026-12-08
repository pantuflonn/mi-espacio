import { cookies } from "next/headers";
import { config, configProblems, googleConfigured, loginMode } from "./config";
import { grantInfo } from "./google/oauth";
import { resumePending, saveAllOn } from "./mirror";
import { isDesktop } from "./escritorio";
import { SESSION_COOKIE, isAdmin, isRealAccount, localUser, userForSession, type User } from "./session";
import { usernameOf } from "./social";
import { storageWhere } from "./storage-choice";
import type { SessionDTO } from "@/shared/types";
import { profileOf, profileSetupDone, profileTopbarClearOf, profileVideosStillOf, sidebarAutoHideOf, themeOf } from "./profile";
import { appVersion, cloudEnabled, cloudLoginRequired } from "./cloud/config";
import { CLOUD_PROVIDER, isGuest } from "./cloud/gate";
import { getConnection } from "./connections/store";
import { pcFolderPath } from "./pc-folder";
import { pinEnabled } from "./pin";
import { pinAvailable } from "./pin-reset";
import { getPreference } from "./workspace";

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
  const cloud = getConnection(user.id, CLOUD_PROVIDER);
  const cloudRequired = cloudLoginRequired();
  const guest = isGuest(user.id);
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
    profileTopbarClear: profileTopbarClearOf(user),
    profileVideosStill: profileVideosStillOf(user),
    pinEnabled: pinEnabled(user.id),
    trashAutoEmpty: getPreference(user, "trash.autoEmpty") === "1",
    pinAvailable: pinAvailable(user.id),
    login: loginMode(),
    account: loginMode() === "google" || isRealAccount(user),
    desktop: isDesktop(),
    guest,
    appVersion: appVersion(),
    cloud: { required: cloudRequired, connected: cloudEnabled() && !!cloud, email: cloud?.accountName || null },
    pcFolder: pcFolderPath(user),
    isAdmin: isAdmin(user),
    username: usernameOf(user),
    googleConfigured: googleConfigured(),
    driveSaveAll: local && saveAllOn(user.id),
    // With accounts (Google sign-in, or the desktop app's required entrance) the first time asks for the name.
    profileSetup: (loginMode() !== "google" && !cloudRequired) || guest || profileSetupDone(user),
  };
}
