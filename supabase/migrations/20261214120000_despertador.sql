-- Despertador · que la nube no se duerma.
-- Supabase pausa los proyectos del plan gratis que tienen poca actividad en una semana (no borra
-- nada, pero hasta reanudarlo a mano no andan los perfiles ni los amigos). El Worker
-- miiseik-archivos llama a despertar() cada 6 horas: una fila que guarda la hora del último
-- llamado. Solo agrega una tabla y una función: la app no las usa.

create table public.despertador (
  id smallint primary key default 1 check (id = 1),
  visto timestamptz not null default now()
);
-- Sin reglas: nadie la lee ni la escribe directo, solo despertar().
alter table public.despertador enable row level security;
revoke all on public.despertador from anon, authenticated;
insert into public.despertador (id) values (1);

-- No recibe nada y solo pone la hora actual en esa fila.
create function public.despertar() returns timestamptz
language sql security definer set search_path = '' as $$
  update public.despertador set visto = now() where id = 1 returning visto;
$$;
revoke all on function public.despertar() from public;
grant execute on function public.despertar() to anon;
