/**
 * The profile is Mi espacio's own: the Google account's name and photo are never shown, the first
 * time the app asks for a name, and the banner and the background around the card (each an image
 * and/or a color) belong to the profile.
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.OPEN_SIGNUP = "1";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

async function mods() {
  return {
    session: await import("../../src/server/session"),
    profile: await import("../../src/server/profile"),
    people: await import("../../src/server/people"),
    social: await import("../../src/server/social"),
  };
}

test("the Google account's name and photo are not used; the person chooses theirs", async () => {
  const m = await mods();
  const ana = m.session.signInWithIdentity("google", {
    subject: "sub-ana",
    email: "ana@example.com",
    emailVerified: true,
    name: "Ana María Pérez",
    picture: "https://lh3.googleusercontent.com/foto-de-google",
  });
  const bruno = m.session.signInWithIdentity("google", { subject: "sub-bruno", email: "bruno@example.com", emailVerified: true, name: "Bruno", picture: null });
  const before = m.profile.profileOf(ana);
  assert.equal(before.avatarUrl, null, "no Google photo");
  assert.ok(!before.displayName.includes("Pérez"), "no Google name");
  assert.equal(m.social.usernameOf(ana).startsWith("usuario"), true, "the automatic @username doesn't come from the Google name either");
  assert.equal(m.people.publicProfile(bruno, ana.id).avatarUrl, null);
  assert.equal(m.profile.profileSetupDone(ana), false, "the app asks the first time");
  assert.equal(m.people.searchPeople(bruno, "Pérez").length, 0, "nobody finds her by her Google name");

  m.profile.setDisplayName(ana, "Anita");
  m.social.setUsername(ana, "anita");
  m.profile.markProfileSetup(ana);
  assert.equal(m.profile.profileSetupDone(ana), true);
  assert.equal(m.people.publicProfile(bruno, ana.id).displayName, "Anita");
  assert.equal(m.people.searchPeople(bruno, "anita")[0]?.id, ana.id);

  // Signing in again (Google sends its name and photo again): nothing changes in Mi espacio.
  const again = m.session.signInWithIdentity("google", { subject: "sub-ana", email: "ana@example.com", emailVerified: true, name: "Otro Nombre", picture: "https://lh3.googleusercontent.com/otra" });
  assert.equal(m.profile.profileOf(again).displayName, "Anita");
  assert.equal(m.profile.profileOf(again).avatarUrl, null);
});

test("the banner: a color, an image, both, or the app's own", async () => {
  const m = await mods();
  const carla = m.session.signInWithIdentity("google", { subject: "sub-carla", email: "carla@example.com", emailVerified: true, name: "Carla", picture: null });
  const dario = m.session.signInWithIdentity("google", { subject: "sub-dario", email: "dario@example.com", emailVerified: true, name: "Dario", picture: null });
  assert.deepEqual(m.profile.bannerOf(carla), { bannerUrl: null, bannerColor: null, bannerVideo: false });
  assert.throws(() => m.profile.setBannerColor(carla, "rojo"), (e: { status?: number }) => e.status === 400);
  assert.equal(m.profile.setBannerColor(carla, "#DB2777").bannerColor, "#db2777");
  await assert.rejects(m.profile.setBanner(carla, Buffer.from("x"), "text/plain"), (e: { status?: number }) => e.status === 400);
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const b = await m.profile.setBanner(carla, png, "image/png");
  assert.match(b.bannerUrl ?? "", new RegExp(`^/api/people/${carla.id}/banner\\?v=\\d+$`));
  assert.equal(b.bannerColor, "#db2777", "the color stays behind the image");
  const seen = m.people.publicProfile(dario, carla.id);
  assert.deepEqual([seen.bannerUrl, seen.bannerColor], [b.bannerUrl, "#db2777"]);
  const img = await m.people.bannerImageOf(dario, carla.id);
  assert.equal(img.mime, "image/png");
  assert.equal(img.bytes.length, png.length);
  const removed = await m.profile.removeBannerImage(carla);
  assert.deepEqual(removed, { bannerUrl: null, bannerColor: "#db2777", bannerVideo: false });
  assert.deepEqual(m.profile.setBannerColor(carla, null), { bannerUrl: null, bannerColor: null, bannerVideo: false });
});

test("the background around the profile: its own image and color, apart from the banner", async () => {
  const m = await mods();
  const elena = m.session.signInWithIdentity("google", { subject: "sub-elena", email: "elena@example.com", emailVerified: true, name: "Elena", picture: null });
  const fede = m.session.signInWithIdentity("google", { subject: "sub-fede", email: "fede@example.com", emailVerified: true, name: "Fede", picture: null });
  assert.deepEqual(m.profile.backgroundOf(elena), { backgroundUrl: null, backgroundColor: null, backgroundVideo: false });
  assert.throws(() => m.profile.setBackgroundColor(elena, "#12345"), (e: { status?: number }) => e.status === 400);
  assert.equal(m.profile.setBackgroundColor(elena, "#0F172A").backgroundColor, "#0f172a");
  await assert.rejects(m.profile.setBackground(elena, Buffer.from("x"), "application/pdf"), (e: { status?: number }) => e.status === 400);
  const png = Buffer.from("89504e470d0a1a0a0000000d494844520000", "hex");
  const bg = await m.profile.setBackground(elena, png, "image/png");
  assert.match(bg.backgroundUrl ?? "", new RegExp(`^/api/people/${elena.id}/background\\?v=\\d+$`));
  // The banner is untouched, and the other way around.
  assert.deepEqual(m.profile.bannerOf(elena), { bannerUrl: null, bannerColor: null, bannerVideo: false });
  const banner = await m.profile.setBanner(elena, Buffer.from("89504e470d0a1a0a", "hex"), "image/png");
  assert.equal(m.profile.backgroundOf(elena).backgroundUrl, bg.backgroundUrl);
  const seen = m.people.publicProfile(fede, elena.id);
  assert.deepEqual([seen.backgroundUrl, seen.backgroundColor, seen.bannerUrl], [bg.backgroundUrl, "#0f172a", banner.bannerUrl]);
  const img = await m.people.backgroundImageOf(fede, elena.id);
  assert.equal(img.bytes.length, png.length, "the background's own image, not the banner's");
  assert.deepEqual(await m.profile.removeBackgroundImage(elena), { backgroundUrl: null, backgroundColor: "#0f172a", backgroundVideo: false });
  assert.ok(m.profile.bannerOf(elena).bannerUrl, "removing the background leaves the banner");
  assert.deepEqual(m.profile.setBackgroundColor(elena, null), { backgroundUrl: null, backgroundColor: null, backgroundVideo: false });
  await assert.rejects(m.people.backgroundImageOf(fede, elena.id), (e: { status?: number }) => e.status === 404);
});

test("the banner and the background can be a short video (mp4 or webm), the photo can't", async () => {
  const m = await mods();
  const gael = m.session.signInWithIdentity("google", { subject: "sub-gael", email: "gael@example.com", emailVerified: true, name: "Gael", picture: null });
  const hugo = m.session.signInWithIdentity("google", { subject: "sub-hugo", email: "hugo@example.com", emailVerified: true, name: "Hugo", picture: null });
  const mp4 = Buffer.from("000000186674797069736f6d00000200", "hex");
  const webm = Buffer.from("1a45dfa39f4286810142f781", "hex");
  // It has to be what its type says.
  await assert.rejects(m.profile.setBackground(gael, Buffer.alloc(40, 7), "video/mp4"), (e: { status?: number }) => e.status === 400);
  await assert.rejects(m.profile.setBackground(gael, mp4, "video/webm"), (e: { status?: number }) => e.status === 400);
  await assert.rejects(m.profile.setBackground(gael, mp4, "video/quicktime"), (e: { status?: number }) => e.status === 400);
  // More than 5 MB is refused, a video too.
  const big = Buffer.alloc(5 * 1024 * 1024 + 1);
  mp4.copy(big);
  await assert.rejects(m.profile.setBackground(gael, big, "video/mp4"), (e: { status?: number }) => e.status === 413);
  const bg = await m.profile.setBackground(gael, mp4, "video/mp4");
  assert.equal(bg.backgroundVideo, true);
  const banner = await m.profile.setBanner(gael, webm, "video/webm");
  assert.equal(banner.bannerVideo, true);
  const seen = m.people.publicProfile(hugo, gael.id);
  assert.deepEqual([seen.backgroundVideo, seen.bannerVideo], [true, true]);
  const file = await m.people.backgroundImageOf(hugo, gael.id);
  assert.equal(file.mime, "video/mp4");
  assert.equal(file.bytes.length, mp4.length);
  // An image in its place goes back to «not a video».
  const png = Buffer.from("89504e470d0a1a0a0000000d494844520000", "hex");
  assert.equal((await m.profile.setBackground(gael, png, "image/png")).backgroundVideo, false);
  // The photo is only an image.
  await assert.rejects(m.profile.setAvatar(gael, mp4, "video/mp4"), (e: { status?: number }) => e.status === 400);
});

test("the profiles' videos move unless the person turns them off in Ajustes (Windows' animations don't count)", async () => {
  const m = await mods();
  const { sessionDTO } = await import("../../src/server/server-user");
  const leo = m.session.signInWithIdentity("google", { subject: "sub-leo-videos", email: "leo-videos@example.com", emailVerified: true, name: "Leo", picture: null });
  assert.equal(m.profile.profileVideosStillOf(leo), false);
  assert.equal(sessionDTO(leo).profileVideosStill, false);
  assert.equal(m.profile.setProfileVideosStill(leo, true), true);
  assert.equal(sessionDTO(leo).profileVideosStill, true);
  m.profile.setProfileVideosStill(leo, false);
  assert.equal(m.profile.profileVideosStillOf(leo), false);
  assert.throws(() => m.profile.setProfileVideosStill(leo, "sí"), /inválido/);
});
