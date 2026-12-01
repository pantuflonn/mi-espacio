import { redirect } from "next/navigation";
import { config, configProblems, loginMode } from "@/server/config";
import { safeReturnTo } from "@/server/google/oauth";
import { serverUser } from "@/server/server-user";
import { APP_NAME } from "@/shared/brand";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; returnTo?: string }> }) {
  const { error, returnTo } = await searchParams;
  const problems = configProblems();
  // Local mode without accounts: there is nothing to sign in to.
  if (problems.length === 0 && loginMode() === "none") redirect(safeReturnTo(returnTo));
  if (problems.length === 0 && (await serverUser())) redirect(safeReturnTo(returnTo));
  const start = `/api/auth/google/start?kind=login&returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
  const local = config.storageMode === "local";
  return (
    <main className="login">
      <div className="login__box">
        <h1>{APP_NAME}</h1>
        <p>Tu espacio de trabajo y archivo digital. Entrá con tu cuenta de Google: cada cuenta tiene sus propias carpetas y documentos, separados de los demás.</p>
        {problems.length > 0 && (
          <div className="notice notice--error">
            <div className="grow">
              <strong>Falta configuración del servidor:</strong>
              <ul>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              Revisá el archivo <code>.env</code> (ver <code>docs/GOOGLE_SETUP.md</code>).
              {!local && (
                <p style={{ margin: "8px 0 0", color: "var(--fg)" }}>
                  Para probar la app sin Google: cerrá el servidor (<kbd>Ctrl</kbd>+<kbd>C</kbd> en la terminal) y ejecutá <code>npm run local</code>.
                </p>
              )}
            </div>
          </div>
        )}
        {error && <div className="notice notice--error">{error}</div>}
        <a className="btn btn--primary btn--google" href={start} aria-disabled={problems.length > 0} style={problems.length ? { pointerEvents: "none", opacity: 0.5 } : undefined}>
          Continuar con Google
        </a>
        <p style={{ fontSize: 13, marginTop: 20 }}>
          Google verifica quién sos y la app usa solo tu correo para reconocerte: nunca tu contraseña, y tampoco tu nombre ni tu foto de Google (en {APP_NAME} los elegís vos). Iniciar sesión <strong>no</strong> da acceso a tu
          Drive ni a tu Gmail: {local ? "tus documentos se guardan en esta PC, y" : "después de entrar se pide aparte el permiso de Drive (solo para los archivos que crea esta app), y"} Drive y Gmail se
          conectan por separado, desde Conexiones.
        </p>
      </div>
    </main>
  );
}
