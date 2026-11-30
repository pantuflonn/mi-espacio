# Windows version of start-accounts-env.sh: the fake Google (4010), the fake Discord/Steam (4020)
# and the app in local mode with accounts on (3400), with a throwaway data folder.
# Needs `npm run build` first. Prints the folder and the process ids; stop them with
#   Get-Content <carpeta>\pids | ForEach-Object { Stop-Process -Id $_ -Force }
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
$data = if ($env:DATA_DIR) { $env:DATA_DIR } else { Join-Path $env:TEMP ("mi-espacio-cuentas-" + [guid]::NewGuid().ToString("N").Substring(0, 8)) }
New-Item -ItemType Directory -Force $data | Out-Null
$pids = Join-Path $data "pids"

$env:GOOGLE_CLIENT_ID = "fake-client.apps.googleusercontent.com"; $env:GOOGLE_CLIENT_SECRET = "fake-secret"
$env:DISCORD_CLIENT_ID = "fake-discord"; $env:DISCORD_CLIENT_SECRET = "fake-discord-secret"

function Start-Bg($port, $script, $log) {
  $env:PORT = $port
  $p = Start-Process -FilePath node -ArgumentList "--import", "tsx", $script -RedirectStandardOutput (Join-Path $data "$log.log") -RedirectStandardError (Join-Path $data "$log.err") -NoNewWindow -PassThru
  Add-Content $pids $p.Id
}
Start-Bg 4010 "tests/fake-google/drive-server.ts" "fake-google"
Start-Bg 4020 "tests/fake-services/server.ts" "fake-services"
Remove-Item Env:PORT

$env:STORAGE_MODE = "local"; $env:ALLOW_LOCAL_MODE = "1"; $env:DATA_DIR = (Join-Path $data "app"); $env:APP_URL = "http://localhost:3400"
$env:ALLOWED_EMAILS = "ana@example.com,bruno@example.com,carla@example.com"
$env:GOOGLE_AUTH_URL = "http://127.0.0.1:4010/auth"; $env:GOOGLE_API_BASE = "http://127.0.0.1:4010"; $env:GMAIL_API_BASE = "http://127.0.0.1:4010"
$env:GOOGLE_OAUTH_TOKEN_URL = "http://127.0.0.1:4010/token"; $env:GOOGLE_USERINFO_URL = "http://127.0.0.1:4010/userinfo"; $env:GOOGLE_REVOKE_URL = "http://127.0.0.1:4010/revoke"
$env:DISCORD_AUTH_URL = "http://127.0.0.1:4020/discord/oauth2/authorize"; $env:DISCORD_API_BASE = "http://127.0.0.1:4020/discord/api"; $env:DISCORD_ISSUER = "http://127.0.0.1:4020"
$env:STEAM_OPENID_URL = "http://127.0.0.1:4020/steam/openid/login"; $env:STEAM_COMMUNITY_BASE = "http://127.0.0.1:4020/steam/community"; $env:STEAM_API_BASE = "http://127.0.0.1:4020/steam/api"
$app = Start-Process -FilePath node -ArgumentList "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "3400" -RedirectStandardOutput (Join-Path $data "app.log") -RedirectStandardError (Join-Path $data "app.err") -NoNewWindow -PassThru
Add-Content $pids $app.Id

for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest http://localhost:3400/api/health -UseBasicParsing -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep 1 }
}
Write-Output "listo: datos en $data, procesos en $pids"
