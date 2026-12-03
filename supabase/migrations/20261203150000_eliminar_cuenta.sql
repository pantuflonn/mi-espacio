-- 0.3.6 · Ajustes › Cuenta › «Eliminar cuenta». Solo agrega una función: cada persona borra su
-- propia cuenta (auth.users), y con ella, en cascada, su perfil, seguidores, solicitudes, bloqueos,
-- lo que mostraba (carpetas y documentos publicados) y sus comentarios. La app borra antes sus
-- archivos del Worker (foto, banner, fondo, copias y portadas), que solo puede borrar el dueño.
-- La cuenta administradora no se borra desde la app (se quedaría sin quien modere).

create function public.delete_my_account() returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Sin sesión' using errcode = '28000';
  end if;
  if exists (select 1 from private.admins a where a.user_id = me) then
    raise exception 'La cuenta que administra Miiseik no se puede eliminar desde la app.' using errcode = 'P0001';
  end if;
  delete from auth.users u where u.id = me;
end;
$$;

revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
