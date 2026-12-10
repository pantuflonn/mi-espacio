-- 0.4.6 · Steam y Discord en el perfil, para todos.
-- Cada PC confirma la cuenta con Steam (OpenID, check_authentication) o con Discord (OAuth) y la
-- sube a su propio perfil: hasta ahora solo podía escribirlas service_role, que la app no usa, y
-- por eso los demás no veían las cuentas vinculadas. Solo agrega permisos y reglas: las versiones
-- anteriores de la app siguen igual (no leen ni escriben esta tabla).

create policy "vincular las propias" on public.linked_accounts for insert to authenticated
  with check (user_id = (select auth.uid()));

grant insert (user_id, provider, account_id, account_name, account_url, avatar_url, shown, verified_at)
  on public.linked_accounts to authenticated;
grant update (account_id, account_name, account_url, avatar_url, verified_at)
  on public.linked_accounts to authenticated;

-- Solo enlaces https (la app además revisa a qué sitio apuntan antes de mostrarlos).
alter table public.linked_accounts
  add constraint linked_accounts_account_url_https check (account_url is null or account_url ~ '^https://'),
  add constraint linked_accounts_avatar_url_https check (avatar_url is null or avatar_url ~ '^https://');
