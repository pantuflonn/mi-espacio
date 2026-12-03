/**
 * A stand-in for the parts of Google Drive API v3 (and Gmail send) the app uses, for tests only.
 * It follows the documented request formats strictly (multipart/related uploads, resumable
 * sessions, the `q` query syntax the app emits, appProperties merge semantics, revisions) and
 * answers 400 to anything else, so a malformed request from the app fails the tests.
 *
 *   node --import tsx tests/fake-google/drive-server.ts   (PORT=4010, FAKE_TOKEN=fake-access-token)
 */
import http from "node:http";
import crypto from "node:crypto";

const FOLDER = "application/vnd.google-apps.folder";

interface Rev {
  id: string;
  modifiedTime: string;
  size: number;
  keepForever: boolean;
  bytes: Buffer;
}
interface F {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  trashed: boolean;
  modifiedTime: string;
  revisions: Rev[];
}

export function createFakeGoogle(token = "fake-access-token") {
  const files = new Map<string, F>();
  const sessions = new Map<string, { method: "POST" | "PATCH"; id?: string; meta: any; mime: string }>();
  const sentMail: string[] = [];
  const userinfo = new Map<string, string>();
  const stats: { requests: number; failNext: number; revoked?: number } = { requests: 0, failNext: 0 };
  const id = () => crypto.randomBytes(12).toString("base64url");
  const now = () => new Date().toISOString();

  function view(f: F) {
    const head = f.revisions[f.revisions.length - 1];
    return {
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      parents: f.parents,
      appProperties: f.appProperties,
      trashed: f.trashed,
      modifiedTime: f.modifiedTime,
      ...(f.mimeType === FOLDER ? {} : { size: String(head?.size ?? 0), headRevisionId: head?.id }),
    };
  }

  function mergeProps(f: F, props: Record<string, string | null> | undefined) {
    for (const [k, v] of Object.entries(props ?? {})) {
      if (v === null) delete f.appProperties[k];
      else f.appProperties[k] = String(v);
    }
  }

  function addRevision(f: F, bytes: Buffer) {
    f.revisions.push({ id: id(), modifiedTime: now(), size: bytes.length, keepForever: false, bytes });
    f.modifiedTime = now();
  }

  function create(meta: any, bytes: Buffer | null): F {
    if (!meta || typeof meta.name !== "string") throw new Bad("missing name");
    const f: F = {
      id: id(),
      name: meta.name,
      mimeType: meta.mimeType ?? "application/octet-stream",
      parents: meta.parents ?? ["root"],
      appProperties: {},
      trashed: false,
      modifiedTime: now(),
      revisions: [],
    };
    mergeProps(f, meta.appProperties);
    if (f.mimeType !== FOLDER) addRevision(f, bytes ?? Buffer.alloc(0));
    files.set(f.id, f);
    return f;
  }

  class Bad extends Error {}

  /** The subset of Drive's query language the app sends. */
  function matches(f: F, q: string): boolean {
    const clauses = q.split(/\s+and\s+(?![^{]*})/);
    return clauses.every((c) => {
      c = c.trim();
      let m: RegExpExecArray | null;
      if ((m = /^'([^']+)' in parents$/.exec(c))) return f.parents.includes(m[1]);
      if ((m = /^trashed = (true|false)$/.exec(c))) return f.trashed === (m[1] === "true");
      if ((m = /^mimeType (=|!=) '([^']+)'$/.exec(c))) return m[1] === "=" ? f.mimeType === m[2] : f.mimeType !== m[2];
      if ((m = /^appProperties has \{ key='([^']+)' and value='([^']*)' \}$/.exec(c))) return f.appProperties[m[1]] === m[2];
      if ((m = /^fullText contains '((?:[^'\\]|\\.)*)'$/.exec(c))) {
        const needle = m[1].replace(/\\(.)/g, "$1").toLowerCase();
        const head = f.revisions[f.revisions.length - 1];
        return f.name.toLowerCase().includes(needle) || (head ? head.bytes.toString("latin1").toLowerCase().includes(needle) : false);
      }
      throw new Bad(`unsupported query clause: ${c}`);
    });
  }

  function parseMultipart(body: Buffer, contentType: string): { meta: any; media: Buffer } {
    const b = /boundary=([^;]+)/.exec(contentType)?.[1];
    if (!contentType.startsWith("multipart/related") || !b) throw new Bad("multipart/related with boundary required");
    const sep = Buffer.from(`--${b}`);
    const parts: Buffer[] = [];
    let start = body.indexOf(sep);
    while (start >= 0) {
      const next = body.indexOf(sep, start + sep.length);
      if (next < 0) break;
      parts.push(body.subarray(start + sep.length + 2, next - 2));
      start = next;
    }
    if (parts.length !== 2) throw new Bad(`expected 2 parts, got ${parts.length}`);
    const split = (p: Buffer) => {
      const i = p.indexOf("\r\n\r\n");
      return { headers: p.subarray(0, i).toString(), body: p.subarray(i + 4) };
    };
    const a = split(parts[0]);
    const m = split(parts[1]);
    if (!/application\/json/i.test(a.headers)) throw new Bad("first part must be JSON metadata");
    return { meta: JSON.parse(a.body.toString("utf8")), media: m.body };
  }

  const server = http.createServer(async (req, res) => {
    stats.requests++;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, data?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(data === undefined ? "" : JSON.stringify(data));
    };
    const error = (status: number, reason: string, message = reason) => send(status, { error: { code: status, message, errors: [{ reason, message }] } });
    try {
      if (url.pathname === "/__stats") return send(200, { files: files.size, revoked: stats.revoked ?? 0, requests: stats.requests, sentMail: sentMail.length, lastMail: sentMail[sentMail.length - 1] ?? null });
      if (url.pathname === "/__fail") {
        stats.failNext = Number(url.searchParams.get("n") ?? 1);
        return send(200, { ok: true });
      }
      // For trying the app by hand: «Continuar con Google» lands here, a page to pick a test account
      // (FAKE_ACCOUNTS, comma-separated), which goes back with the code the token endpoint expects.
      if (url.pathname === "/auth" && req.method === "GET") {
        const back = new URL(url.searchParams.get("redirect_uri") ?? "http://localhost/");
        const items = (process.env.FAKE_ACCOUNTS ?? "ana,bruno,carla")
          .split(",")
          .filter((w) => /^[a-z0-9]+$/.test(w))
          .map((w) => {
            back.search = new URLSearchParams({ state: url.searchParams.get("state") ?? "", code: `login.${w}.${url.searchParams.get("nonce") ?? ""}` }).toString();
            return `<li><a href="${back.toString().replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">${w}@example.com</a></li>`;
          })
          .join("");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(`<!doctype html><meta charset="utf-8"><title>Google (simulado)</title><h1>Elegí una cuenta de prueba</h1><ul>${items}</ul>`);
      }
      // OAuth token endpoint (refresh only): refresh tokens starting with "revoked" were revoked.
      if (url.pathname === "/token" && req.method === "POST") {
        const form = new URLSearchParams(body.toString());
        if (form.get("grant_type") === "authorization_code") {
          // Sign-in: the code names the test account; PKCE and the redirect URI must be present.
          if (!form.get("code_verifier") || !form.get("redirect_uri") || !form.get("client_secret")) return send(400, { error: "invalid_request" });
          // «Continuar con Google» (openid email profile): code "login.<name>.<nonce>[.unverified]".
          // The ID token is like Google's (header.payload.signature); its claims are what matters here.
          const login = /^login\.([a-z0-9]+)\.([\w-]+)(\.unverified)?$/.exec(form.get("code") ?? "");
          if (login) {
            const [, who, nonce, unverified] = login;
            const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
            const claims = {
              iss: "https://accounts.google.com",
              aud: form.get("client_id"),
              sub: `sub-${who}`,
              email: `${who}@example.com`,
              email_verified: !unverified,
              name: who[0].toUpperCase() + who.slice(1),
              picture: null,
              nonce,
              iat: Math.floor(Date.now() / 1000),
              exp: Math.floor(Date.now() / 1000) + 3600,
            };
            const access = `${token}-login-${who}`;
            userinfo.set(access, claims.email);
            return send(200, { access_token: access, expires_in: 3599, scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile", token_type: "Bearer", id_token: `${b64({ alg: "RS256", kid: "fake" })}.${b64(claims)}.c2ln` });
          }
          const accounts: Record<string, { email: string; scope: string }> = {
            owner: { email: "dueno@example.com", scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.file" },
            intruder: { email: "intruso@example.com", scope: "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.file" },
            noscope: { email: "dueno@example.com", scope: "openid https://www.googleapis.com/auth/userinfo.email" },
          };
          const acc = accounts[form.get("code") ?? ""];
          if (!acc) return send(400, { error: "invalid_grant" });
          const access = acc.email === "dueno@example.com" ? token : `${token}-${form.get("code")}`;
          userinfo.set(access, acc.email);
          return send(200, { access_token: access, refresh_token: `r-${form.get("code")}`, expires_in: 3599, scope: acc.scope, token_type: "Bearer" });
        }
        if (form.get("grant_type") !== "refresh_token") return send(400, { error: "unsupported_grant_type" });
        if (!form.get("refresh_token") || form.get("refresh_token")!.startsWith("revoked")) return send(400, { error: "invalid_grant" });
        return send(200, { access_token: token, expires_in: 3599, scope: "https://www.googleapis.com/auth/drive.file", token_type: "Bearer" });
      }
      if (url.pathname === "/revoke" && req.method === "POST") {
        stats.revoked = (stats.revoked ?? 0) + 1;
        return send(200, {});
      }
      if (url.pathname === "/userinfo") {
        const email = userinfo.get((req.headers.authorization ?? "").replace(/^Bearer /, "")) ?? (req.headers.authorization === `Bearer ${token}` ? "dueno@example.com" : null);
        if (!email) return send(401, { error: "invalid_token" });
        return send(200, { sub: "1", email, email_verified: true, name: email.split("@")[0], picture: null });
      }
      if (req.headers.authorization !== `Bearer ${token}`) return error(401, "authError", "Invalid Credentials");
      if (stats.failNext > 0) {
        stats.failNext--;
        return error(503, "backendError");
      }
      const p = url.pathname;
      let m: RegExpExecArray | null;

      // Gmail
      if (req.method === "POST" && p === "/gmail/v1/users/me/messages/send") {
        const raw = JSON.parse(body.toString()).raw;
        if (typeof raw !== "string") throw new Bad("raw required");
        sentMail.push(Buffer.from(raw, "base64url").toString("utf8"));
        return send(200, { id: id(), threadId: id(), labelIds: ["SENT"] });
      }

      // resumable sessions
      if ((m = /^\/upload\/session\/([\w-]+)$/.exec(p)) && req.method === "PUT") {
        const s = sessions.get(m[1]);
        if (!s) return error(404, "notFound");
        sessions.delete(m[1]);
        if (s.method === "POST") return send(200, view(create(s.meta, body)));
        const f = files.get(s.id!);
        if (!f) return error(404, "notFound");
        if (s.meta?.name) f.name = s.meta.name;
        if (s.meta?.mimeType) f.mimeType = s.meta.mimeType;
        addRevision(f, body);
        return send(200, view(f));
      }
      if (p === "/upload/drive/v3/files" && req.method === "POST") {
        const type = url.searchParams.get("uploadType");
        if (type === "multipart") {
          const { meta, media } = parseMultipart(body, req.headers["content-type"] ?? "");
          return send(200, view(create(meta, media)));
        }
        if (type === "resumable") {
          const sid = id();
          sessions.set(sid, { method: "POST", meta: JSON.parse(body.toString() || "{}"), mime: String(req.headers["x-upload-content-type"] ?? "") });
          return send(200, undefined, { Location: `http://${req.headers.host}/upload/session/${sid}` });
        }
        throw new Bad("uploadType");
      }
      if ((m = /^\/upload\/drive\/v3\/files\/([\w-]+)$/.exec(p)) && req.method === "PATCH") {
        const f = files.get(m[1]);
        if (!f) return error(404, "notFound");
        const type = url.searchParams.get("uploadType");
        if (type === "media") {
          if (req.headers["content-type"]) f.mimeType = String(req.headers["content-type"]);
          addRevision(f, body);
          return send(200, view(f));
        }
        if (type === "resumable") {
          const sid = id();
          sessions.set(sid, { method: "PATCH", id: f.id, meta: JSON.parse(body.toString() || "{}"), mime: String(req.headers["x-upload-content-type"] ?? "") });
          return send(200, undefined, { Location: `http://${req.headers.host}/upload/session/${sid}` });
        }
        throw new Bad("uploadType");
      }

      if (p === "/drive/v3/files" && req.method === "POST") return send(200, view(create(JSON.parse(body.toString()), null)));
      if (p === "/drive/v3/files" && req.method === "GET") {
        const q = url.searchParams.get("q");
        if (!q) throw new Bad("q required");
        return send(200, { files: [...files.values()].filter((f) => matches(f, q)).map(view) });
      }
      if ((m = /^\/drive\/v3\/files\/([\w-]+)$/.exec(p))) {
        const f = files.get(m[1]);
        if (!f) return error(404, "notFound", `File not found: ${m[1]}`);
        if (req.method === "GET") {
          if (url.searchParams.get("alt") === "media") {
            if (f.mimeType === FOLDER) throw new Bad("folders have no media");
            res.writeHead(200, { "Content-Type": f.mimeType });
            return res.end(f.revisions[f.revisions.length - 1].bytes);
          }
          return send(200, view(f));
        }
        if (req.method === "DELETE") {
          files.delete(f.id);
          res.writeHead(204);
          return res.end();
        }
        if (req.method === "PATCH") {
          const patch = body.length ? JSON.parse(body.toString()) : {};
          if (typeof patch.name === "string") f.name = patch.name;
          if (typeof patch.trashed === "boolean") f.trashed = patch.trashed;
          mergeProps(f, patch.appProperties);
          const add = url.searchParams.get("addParents");
          const remove = url.searchParams.get("removeParents");
          if (add) {
            if (!files.has(add)) return error(404, "notFound");
            f.parents = [...f.parents.filter((x) => x !== remove), add];
          }
          f.modifiedTime = now();
          return send(200, view(f));
        }
      }
      if ((m = /^\/drive\/v3\/files\/([\w-]+)\/revisions$/.exec(p)) && req.method === "GET") {
        const f = files.get(m[1]);
        if (!f) return error(404, "notFound");
        return send(200, { revisions: f.revisions.map(({ bytes: _b, ...r }) => ({ ...r, size: String(r.size) })) });
      }
      if ((m = /^\/drive\/v3\/files\/([\w-]+)\/revisions\/([\w-]+)$/.exec(p))) {
        const f = files.get(m[1]);
        const r = f?.revisions.find((x) => x.id === m![2]);
        if (!f || !r) return error(404, "notFound");
        if (req.method === "GET" && url.searchParams.get("alt") === "media") {
          res.writeHead(200, { "Content-Type": f.mimeType });
          return res.end(r.bytes);
        }
        if (req.method === "PATCH") {
          const patch = JSON.parse(body.toString() || "{}");
          if (typeof patch.keepForever === "boolean") r.keepForever = patch.keepForever;
          return send(200, { id: r.id, keepForever: r.keepForever });
        }
      }
      return error(400, "badRequest", `unsupported: ${req.method} ${p}`);
    } catch (e) {
      if (e instanceof Bad) return error(400, "badRequest", e.message);
      console.error("[fake-google]", e);
      return error(500, "internalError");
    }
  });
  return { server, files, sentMail };
}

if (process.argv[1]?.endsWith("drive-server.ts")) {
  const port = Number(process.env.PORT ?? 4010);
  const { server } = createFakeGoogle(process.env.FAKE_TOKEN ?? "fake-access-token");
  server.listen(port, "127.0.0.1", () => console.log(`fake Google APIs on http://127.0.0.1:${port}`));
}
