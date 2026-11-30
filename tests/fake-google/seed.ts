/**
 * Prepares a database for running the app in Drive mode against the fake Google server:
 * a user, a Drive grant whose access token the fake accepts, and a session. Prints the session
 * cookie value. Use the same DATA_DIR and TOKEN_ENCRYPTION_KEY as the app.
 */
import { claimOwnerIfUnset, createSession, upsertUser } from "../../src/server/session";
import { storeGrant } from "../../src/server/google/oauth";

const email = process.env.SEED_EMAIL ?? "dueno@example.com";
claimOwnerIfUnset(email);
const user = upsertUser(email, "Dueño de prueba", null);
storeGrant(
  user.id,
  "drive",
  { access_token: process.env.FAKE_TOKEN ?? "fake-access-token", refresh_token: "fake-refresh", expires_in: 365 * 24 * 3600, scope: "openid email profile https://www.googleapis.com/auth/drive.file", token_type: "Bearer" },
  email,
);
storeGrant(
  user.id,
  "gmail",
  { access_token: process.env.FAKE_TOKEN ?? "fake-access-token", refresh_token: "fake-refresh-gmail", expires_in: 365 * 24 * 3600, scope: "openid email https://www.googleapis.com/auth/gmail.send", token_type: "Bearer" },
  email,
);
console.log(createSession(user.id, "seed").token);
