/**
 * Discord and Steam as the app talks to them, for tests only (the app uses discord.com and
 * steamcommunity.com for real). They follow the documented formats and refuse anything else, so a
 * request the app builds wrong makes a test fail:
 * - Discord OAuth2: token exchange with HTTP Basic client credentials, form-encoded; refresh;
 *   revoke; /v10/users/@me with a Bearer token.
 * - Steam OpenID 2.0: `check_authentication` confirms only assertions this server issued
 *   (`/steam/__assert` stands in for the person signing in on Steam's page); the public profile
 *   as XML; the Web API's GetPlayerSummaries with a key.
 *   node --import tsx tests/fake-services/server.ts   (PORT=4020)
 */
import http from "node:http";
import crypto from "node:crypto";

export function createFakeServices() {
  const clientId = process.env.DISCORD_CLIENT_ID ?? "fake-discord";
  const clientSecret = process.env.DISCORD_CLIENT_SECRET ?? "fake-discord-secret";
  const steamKey = process.env.STEAM_WEB_API_KEY ?? "fake-steam-key";
  const discordTokens = new Map<string, string>(); // access token -> user name
  const refreshTokens = new Map<string, string>();
  const revoked: string[] = [];
  const assertions = new Map<string, string>(); // signature -> canonical params
  const stats = { revoked: 0, checks: 0 };

  const users: Record<string, { id: string; username: string; global_name: string; avatar: string | null }> = {
    ana: { id: "100000000000000001", username: "ana_dc", global_name: "Ana en Discord", avatar: "abc123" },
    bruno: { id: "100000000000000002", username: "bruno_dc", global_name: "Bruno", avatar: null },
  };
  const steamProfiles: Record<string, { name: string; avatar: string }> = {
    "76561198000000001": { name: "AnaGamer", avatar: "https://avatars.steamstatic.com/ana_full.jpg" },
    "76561198000000002": { name: "BrunoPlays", avatar: "https://avatars.steamstatic.com/bruno_full.jpg" },
  };

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, data: unknown, type = "application/json") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(type === "application/json" ? JSON.stringify(data) : String(data));
    };
    const basicOk = () => req.headers.authorization === `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`;
    const formOk = () => (req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded");
    const p = url.pathname;

    if (p === "/__stats") return send(200, { ...stats, revokedTokens: revoked });

    // ---------- Discord ----------
    if (p === "/discord/api/oauth2/token" && req.method === "POST") {
      if (!formOk() || !basicOk()) return send(401, { error: "invalid_client" });
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        const who = /^dc-([a-z]+)$/.exec(form.get("code") ?? "")?.[1];
        if (!who || !users[who] || !form.get("redirect_uri")) return send(400, { error: "invalid_grant" });
        const access = `dca-${who}-${crypto.randomBytes(6).toString("hex")}`;
        const refresh = `dcr-${who}-${crypto.randomBytes(6).toString("hex")}`;
        discordTokens.set(access, who);
        refreshTokens.set(refresh, who);
        return send(200, { access_token: access, token_type: "Bearer", expires_in: 604800, refresh_token: refresh, scope: "identify" });
      }
      if (form.get("grant_type") === "refresh_token") {
        const who = refreshTokens.get(form.get("refresh_token") ?? "");
        if (!who) return send(400, { error: "invalid_grant" });
        const access = `dca-${who}-${crypto.randomBytes(6).toString("hex")}`;
        discordTokens.set(access, who);
        return send(200, { access_token: access, token_type: "Bearer", expires_in: 604800, refresh_token: form.get("refresh_token"), scope: "identify" });
      }
      return send(400, { error: "unsupported_grant_type" });
    }
    if (p === "/discord/api/oauth2/token/revoke" && req.method === "POST") {
      if (!formOk() || !basicOk()) return send(401, { error: "invalid_client" });
      const t = new URLSearchParams(body).get("token") ?? "";
      discordTokens.delete(t);
      refreshTokens.delete(t);
      revoked.push(t);
      stats.revoked++;
      return send(200, {});
    }
    if (p === "/discord/api/v10/users/@me" && req.method === "GET") {
      const who = discordTokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!who) return send(401, { message: "401: Unauthorized", code: 0 });
      return send(200, users[who]);
    }
    if (p === "/discord/oauth2/authorize") return send(200, "Discord authorize page (fake)", "text/plain");

    // ---------- Steam ----------
    // What the person's browser brings back after signing in on Steam (only for tests).
    if (p === "/steam/__assert") {
      const returnTo = url.searchParams.get("return_to") ?? "";
      const steamId = url.searchParams.get("steamid") ?? "76561198000000001";
      const claimed = `https://steamcommunity.com/openid/id/${steamId}`;
      const params: Record<string, string> = {
        "openid.ns": "http://specs.openid.net/auth/2.0",
        "openid.mode": "id_res",
        "openid.op_endpoint": `http://127.0.0.1:${(server.address() as { port: number }).port}/steam/openid/login`,
        "openid.claimed_id": claimed,
        "openid.identity": claimed,
        "openid.return_to": returnTo,
        "openid.response_nonce": `${new Date().toISOString().replace(/\.\d+Z$/, "Z")}${crypto.randomBytes(4).toString("hex")}`,
        "openid.assoc_handle": "1234567890",
        "openid.signed": "signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle",
      };
      const canonical = ["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce", "assoc_handle"].map((k) => `${k}:${params[`openid.${k}`]}`).join("\n");
      params["openid.sig"] = crypto.createHmac("sha256", "steam-fake").update(canonical).digest("base64");
      assertions.set(params["openid.sig"], canonical);
      return send(200, params);
    }
    if (p === "/steam/openid/login" && req.method === "POST") {
      stats.checks++;
      const form = new URLSearchParams(body);
      if (form.get("openid.mode") !== "check_authentication") return send(400, "error:bad mode", "text/plain");
      const canonical = ["op_endpoint", "claimed_id", "identity", "return_to", "response_nonce", "assoc_handle"].map((k) => `${k}:${form.get(`openid.${k}`)}`).join("\n");
      const ok = assertions.get(form.get("openid.sig") ?? "") === canonical;
      if (ok) assertions.delete(form.get("openid.sig")!); // one use, like Steam's nonce
      return send(200, `ns:http://specs.openid.net/auth/2.0\nis_valid:${ok ? "true" : "false"}\n`, "text/plain");
    }
    let m: RegExpExecArray | null;
    if ((m = /^\/steam\/community\/profiles\/(\d{17})\/?$/.exec(p)) && url.searchParams.get("xml") === "1") {
      const prof = steamProfiles[m[1]];
      if (!prof) return send(200, "<?xml version=\"1.0\"?><response><error><![CDATA[The specified profile could not be found.]]></error></response>", "text/xml");
      return send(200, `<?xml version="1.0" encoding="UTF-8"?><profile><steamID64>${m[1]}</steamID64><steamID><![CDATA[${prof.name}]]></steamID><avatarFull><![CDATA[${prof.avatar}]]></avatarFull></profile>`, "text/xml");
    }
    if (p === "/steam/api/ISteamUser/GetPlayerSummaries/v0002/") {
      if (url.searchParams.get("key") !== steamKey) return send(403, "Forbidden", "text/html");
      const id = url.searchParams.get("steamids") ?? "";
      const prof = steamProfiles[id];
      return send(200, { response: { players: prof ? [{ steamid: id, personaname: `${prof.name} (API)`, profileurl: `https://steamcommunity.com/id/${prof.name}/`, avatarfull: prof.avatar }] : [] } });
    }
    send(404, { error: "not found" });
  });
  return server;
}

if (process.argv[1]?.endsWith("server.ts") && process.argv[1].includes("fake-services")) {
  const port = Number(process.env.PORT ?? 4020);
  createFakeServices().listen(port, "127.0.0.1", () => console.log(`fake Discord/Steam on http://127.0.0.1:${port}`));
}
