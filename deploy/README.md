# Publicar la app

Para usarla desde cualquier dispositivo hace falta un servidor (una PC que quede prendida o un VPS)
con disco persistente (la base SQLite y la caché van en `DATA_DIR`) y HTTPS.

1. `npm ci && npm run build` en el servidor, con `.env` completo (`APP_URL` con `https://`).
2. Instalar el editor en `public/wordcraft/` (ver `wordcraft/README.md`).
3. `npm start` (puerto 3000), mejor como servicio que se reinicie solo (systemd, pm2…).
4. HTTPS con Caddy: `Caddyfile` de esta carpeta.
5. Copias de seguridad: los documentos ya están en Drive; la base se puede reconstruir desde Drive
   (Ajustes › Sincronizar), pero conviene copiar `DATA_DIR/app.db` igual (guarda sesiones y tokens).

Si preferís no abrir la PC a internet, alternativas como Cloudflare Tunnel o Tailscale sirven para
llegar a `http://localhost:3000` de forma segura; en ese caso usá la URL que te den como `APP_URL`.
