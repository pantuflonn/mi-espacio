import { HttpError } from "../http";
import { profileOf } from "../profile";
import type { User } from "../session";
import { USERNAME_MAX, isPrivate, usernameOf } from "../social";
import { getPreference, setPreference } from "../workspace";
import { CloudError, cloudRequest } from "./request";

/** The other usernames to try when the person's is taken in the cloud (or reserved there). */
function* candidates(base: string): Generator<string> {
  yield base;
  for (let i = 2; i < 30; i++) {
    const suffix = String(i);
    yield base.slice(0, USERNAME_MAX - suffix.length).replace(/\.+$/, "") + suffix;
  }
  for (let i = 0; i < 5; i++) yield `usuario${Math.floor(1000 + Math.random() * 9000)}`;
}

async function cloudUsername(token: string, uid: string): Promise<string | null> {
  const rows = await cloudRequest<{ username: string }[]>(`/rest/v1/profiles?id=eq.${encodeURIComponent(uid)}&select=username`, { token });
  return rows[0]?.username ?? null;
}

/**
 * The person's profile in the cloud: created the first time they enter, from the one on this PC
 * (name, @username, public or private, bio). Returns its @username, which may differ from the
 * local one when someone else already had it.
 */
export async function ensureCloudProfile(user: User, token: string, uid: string): Promise<string> {
  const existing = await cloudUsername(token, uid);
  if (existing) {
    setPreference(user, "cloud.username", existing);
    return existing;
  }
  const profile = { id: uid, display_name: profileOf(user).displayName.slice(0, 80), private: isPrivate(user.id) };
  let username: string | null = null;
  for (const candidate of candidates(usernameOf(user))) {
    try {
      await cloudRequest("/rest/v1/profiles", { method: "POST", token, body: { ...profile, username: candidate }, prefer: "return=minimal" });
      username = candidate;
      break;
    } catch (e) {
      if (!(e instanceof CloudError)) throw e;
      // Created meanwhile (another window of the app): it's there.
      if (e.dbCode === "23505" && /profiles_pkey/.test(e.message)) {
        username = await cloudUsername(token, uid);
        break;
      }
      // Taken by someone else, or a word reserved in the cloud: the next one.
      if ((e.dbCode === "23505" && /username/.test(e.message)) || (e.dbCode === "23514" && /username/.test(e.message))) continue;
      throw e;
    }
  }
  if (!username) throw new HttpError(409, "username_taken", "No se pudo elegir un nombre de usuario libre en lo social. Cambiá el tuyo en Perfil y probá de nuevo.");
  setPreference(user, "cloud.username", username);
  await cloudRequest("/rest/v1/profile_details?on_conflict=user_id", {
    method: "POST",
    token,
    body: { user_id: uid, bio: getPreference(user, "profile.bio") ?? "" },
    prefer: "resolution=ignore-duplicates,return=minimal",
  });
  return username;
}
