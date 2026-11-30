/**
 * Fills a throwaway data folder (DATA_DIR) with people, to try the profile, follows, private
 * profiles, blocks and reports by hand with the fake Google (tests/fake-google, page /auth).
 * Accounts: ana (the first: administrator), bruno, carla (private profile) and dario.
 *
 *   DATA_DIR=<carpeta vacía> node --import tsx tests/seed-social.ts
 */
import fs from "node:fs";
import path from "node:path";

process.env.STORAGE_MODE ??= "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.GOOGLE_CLIENT_ID ??= "fake-client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET ??= "fake-secret";

async function main() {
  if (!process.env.DATA_DIR) throw new Error("Falta DATA_DIR (una carpeta de prueba, nunca la de la app)");
  const session = await import("../src/server/session");
  const ws = await import("../src/server/workspace");
  const people = await import("../src/server/people");
  const social = await import("../src/server/social");
  const profile = await import("../src/server/profile");
  const fc = await import("../src/server/favorite-comments");
  const mod = await import("../src/server/moderation");
  const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "fixtures", name));

  const sign = (who: string) =>
    session.signInWithIdentity("google", { subject: `sub-${who}`, email: `${who}@example.com`, emailVerified: true, name: who[0].toUpperCase() + who.slice(1), picture: null });
  const ana = sign("ana");
  session.setSignupOpen(true);
  const bruno = sign("bruno");
  const carla = sign("carla");
  const dario = sign("dario");

  profile.setDisplayName(ana, "Ana Torres");
  people.setBio(ana, "Escribo cuentos cortos y apuntes de viaje.");
  profile.setDisplayName(bruno, "Bruno Díaz");
  people.setBio(bruno, "Estudio Electromecánica. Comparto mis apuntes.");
  profile.setDisplayName(carla, "Carla Méndez");
  people.setBio(carla, "Mi diario de lecturas.");
  profile.setDisplayName(dario, "Darío");
  for (const u of [ana, bruno, carla, dario]) social.usernameOf(u);

  const cuentos = await ws.createFolder(ana, "Cuentos");
  const arbol = await ws.uploadDocument(ana, cuentos.id, "La casa del árbol.docx", fixture("informe.docx"));
  await ws.uploadDocument(ana, cuentos.id, "El faro.rtf", fixture("carta.rtf"));
  const viajes = await ws.createFolder(ana, "Viajes");
  await ws.uploadDocument(ana, viajes.id, "Notas de Córdoba.odt", fixture("apuntes.odt"));
  const diario = await ws.createFolder(ana, "Diario personal");
  await ws.uploadDocument(ana, diario.id, "Privado.txt", fixture("notas.txt"));
  people.setShelfFolders(ana, [cuentos.id, viajes.id]);
  people.setShowcase(ana, [arbol.id]);

  const apuntes = await ws.createFolder(bruno, "Apuntes de taller");
  await ws.uploadDocument(bruno, apuntes.id, "Motores.docx", fixture("informe.docx"));
  people.setShelfFolders(bruno, [apuntes.id]);

  const lecturas = await ws.createFolder(carla, "Lecturas");
  await ws.uploadDocument(carla, lecturas.id, "Rayuela.txt", fixture("notas.txt"));
  people.setShelfFolders(carla, [lecturas.id]);
  social.setPrivate(carla, true);

  people.follow(bruno, ana.id);
  people.follow(ana, bruno.id);
  people.follow(carla, ana.id);
  people.follow(dario, carla.id); // a request: carla is private
  people.follow(bruno, carla.id); // another one

  fc.addFavoriteComment(bruno, ana.id, arbol.id, { body: "¡Me encantó el final!" });
  const feo = fc.addFavoriteComment(dario, ana.id, arbol.id, { body: "Comentario de spam: entrá a mi página" });
  mod.report(bruno, { commentId: feo.id, reason: "spam", details: "Publicidad en los comentarios" });
  console.log(`listo: ${process.env.DATA_DIR}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
