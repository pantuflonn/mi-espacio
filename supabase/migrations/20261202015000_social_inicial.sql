-- Miiseik · lo social en Supabase, versión inicial (2026-12-02).
--
-- Lo social es opcional: los documentos siguen en la PC de cada persona (SQLite) y la app anda sin
-- cuenta y sin internet. Acá va solo lo que ven los demás: perfiles, seguidores, solicitudes,
-- bloqueos, lo publicado (las copias viven en R2), comentarios en Favoritos y reportes.
--
-- Reglas de la casa:
-- - Row Level Security en todas las tablas; nada para «anon» salvo app_config (versión mínima).
-- - Permisos explícitos por columna: lo que una persona no puede cambiar (suspensión, foto de
--   Google, cuentas vinculadas verificadas) no tiene GRANT para «authenticated».
-- - Las reglas de quién ve a quién son las mismas de src/server/social.ts (canSeeProfile).
-- - Los cambios futuros son solo aditivos: conviven versiones viejas de la app con el esquema nuevo.

-- 0. Seguro por defecto: lo que se cree después en public no queda abierto a la API sin un GRANT.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated;

-- Funciones de las reglas: en un esquema que la API no expone.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;
alter default privileges for role postgres in schema private revoke execute on functions from public;

-- 1. Tablas -------------------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique
    constraint profiles_username_formato check (
      username ~ '^[a-z0-9][a-z0-9._]{2,19}$'
      and username !~ '\.\.'
      and username !~ '\.$'
      and username ~ '[a-z]'
      and username not in (
        'admin', 'administrador', 'administracion', 'moderador', 'moderacion', 'soporte', 'ayuda', 'sistema', 'root', 'api', 'app',
        'perfil', 'login', 'ajustes', 'conexiones', 'buscar', 'carpeta', 'carpetas', 'documento', 'documentos', 'inicio',
        'miespacio', 'mi.espacio', 'mi_espacio', 'null', 'undefined', 'usuario.local', 'anonimo', 'miiseik'
      )
    ),
  display_name text not null default '' check (char_length(display_name) <= 80),
  -- Foto propia (en R2) o, si no hay, la de la cuenta de Google (la pone la base, no la persona).
  avatar_key text check (avatar_key is null or (avatar_key like id::text || '/%' and char_length(avatar_key) <= 300)),
  avatar_url text,
  banner_key text check (banner_key is null or (banner_key like id::text || '/%' and char_length(banner_key) <= 300)),
  banner_color text check (banner_color ~ '^#[0-9a-f]{6}$'),
  background_key text check (background_key is null or (background_key like id::text || '/%' and char_length(background_key) <= 300)),
  background_color text check (background_color ~ '^#[0-9a-f]{6}$'),
  private boolean not null default false,
  suspended_at timestamptz,
  suspended_reason text check (char_length(suspended_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Lo que solo ve quien puede ver el perfil completo.
create table public.profile_details (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  bio text not null default '' check (char_length(bio) <= 300),
  updated_at timestamptz not null default now()
);

-- Steam y Discord: solo los escribe el servidor (service_role) después de verificarlos.
create table public.linked_accounts (
  user_id uuid not null references public.profiles (id) on delete cascade,
  provider text not null check (provider in ('steam', 'discord')),
  account_id text not null check (char_length(account_id) <= 100),
  account_name text not null default '' check (char_length(account_name) <= 100),
  account_url text check (char_length(account_url) <= 500),
  avatar_url text check (char_length(avatar_url) <= 1000),
  shown boolean not null default true,
  verified_at timestamptz not null default now(),
  primary key (user_id, provider),
  unique (provider, account_id)
);

create table public.follows (
  follower_id uuid not null references public.profiles (id) on delete cascade,
  followee_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index follows_followee on public.follows (followee_id);

create table public.follow_requests (
  requester_id uuid not null references public.profiles (id) on delete cascade,
  target_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (requester_id, target_id),
  check (requester_id <> target_id)
);
create index follow_requests_target on public.follow_requests (target_id, created_at);

create table public.blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index blocks_blocked on public.blocks (blocked_id);

-- Carpetas que la persona muestra en su perfil (copias; las originales siguen en su PC).
create table public.published_folders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  local_id text not null check (char_length(local_id) between 1 and 100),
  name text not null check (char_length(name) between 1 and 120),
  cover_key text check (cover_key is null or (cover_key like owner_id::text || '/%' and char_length(cover_key) <= 300)),
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, local_id),
  unique (id, owner_id)
);

-- Documentos publicados: en Favoritos (showcase_position 1 a 4) y/o en una carpeta mostrada.
-- Este id es el «id global» del documento: vale fuera de la PC de su dueño.
create table public.published_docs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  local_id text not null check (char_length(local_id) between 1 and 100),
  folder_id uuid,
  showcase_position smallint check (showcase_position between 1 and 4),
  title text not null check (char_length(title) between 1 and 200),
  ext text not null check (ext in ('docx', 'docm', 'dotx', 'dotm', 'doc', 'dot', 'odt', 'ott', 'fodt', 'rtf', 'txt', 'md', 'html', 'htm', 'tex')),
  content_key text check (content_key is null or (content_key like owner_id::text || '/%' and char_length(content_key) <= 300)),
  content_size integer not null default 0 check (content_size between 0 and 20971520),
  cover_key text check (cover_key is null or (cover_key like owner_id::text || '/%' and char_length(cover_key) <= 300)),
  content_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (owner_id, local_id),
  unique (owner_id, showcase_position),
  -- Solo en carpetas del mismo dueño.
  foreign key (folder_id, owner_id) references public.published_folders (id, owner_id),
  check (folder_id is not null or showcase_position is not null)
);
create index published_docs_folder on public.published_docs (folder_id);

-- Comentarios en documentos de Favoritos (nunca dentro del archivo).
create table public.doc_comments (
  id uuid primary key default gen_random_uuid(),
  doc_id uuid not null references public.published_docs (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  parent_id uuid,
  body text not null,
  anchor jsonb check (anchor is null or pg_column_size(anchor) <= 4096),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (id, doc_id),
  -- La respuesta va en el mismo documento que el comentario al que responde.
  foreign key (parent_id, doc_id) references public.doc_comments (id, doc_id) on delete cascade,
  -- Uno borrado no guarda el texto (el reporte guarda su propia copia).
  check ((deleted_at is null and char_length(body) between 1 and 2000) or (deleted_at is not null and body = ''))
);
create index doc_comments_doc on public.doc_comments (doc_id, created_at);
create index doc_comments_author on public.doc_comments (author_id);
create index doc_comments_parent on public.doc_comments (parent_id, doc_id);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  target_id uuid not null references public.profiles (id) on delete cascade,
  comment_id uuid references public.doc_comments (id) on delete set null,
  reason text not null check (reason in ('spam', 'acoso', 'inapropiado', 'suplantacion', 'otro')),
  details text not null default '' check (char_length(details) <= 1000),
  snapshot jsonb check (snapshot is null or pg_column_size(snapshot) <= 8192),
  status text not null default 'open' check (status in ('open', 'dismissed', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,
  check (reporter_id <> target_id)
);
create index reports_status on public.reports (status, created_at);
create index reports_reporter on public.reports (reporter_id);
create index reports_target on public.reports (target_id);
create index reports_comment on public.reports (comment_id);
create index reports_resolved_by on public.reports (resolved_by);
create unique index reports_one_open on public.reports (reporter_id, target_id, coalesce(comment_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'open';

-- Ajustes que la app lee al abrir (por ejemplo, la versión mínima). También sirve de «ping» para
-- que el proyecto gratis no se pause por inactividad.
create table public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);
insert into public.app_config (key, value) values ('min_app_version', '"0.2.0"');

-- La cuenta administradora (la del dueño): se carga a mano una vez, con su uid.
create table private.admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

-- 2. Funciones de las reglas (las mismas de src/server/social.ts) ---------------------------------

create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.admins a where a.user_id = (select auth.uid()));
$$;

create function private.has_blocked(p_blocker uuid, p_blocked uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.blocks b where b.blocker_id = p_blocker and b.blocked_id = p_blocked);
$$;

create function private.blocked_between(p_a uuid, p_b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.blocks b
    where (b.blocker_id = p_a and b.blocked_id = p_b) or (b.blocker_id = p_b and b.blocked_id = p_a)
  );
$$;

create function private.is_following(p_follower uuid, p_followee uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.follows f where f.follower_id = p_follower and f.followee_id = p_followee);
$$;

create function private.has_requested(p_requester uuid, p_target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.follow_requests r where r.requester_id = p_requester and r.target_id = p_target);
$$;

create function private.is_active(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles p where p.id = p_user and p.suspended_at is null);
$$;

-- El perfil completo: siempre el propio; nunca a través de un bloqueo ni de una cuenta
-- suspendida; uno privado, solo para quien lo sigue.
create function private.can_see_profile(p_viewer uuid, p_owner uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_viewer = p_owner or exists (
    select 1 from public.profiles p
    where p.id = p_owner
      and p.suspended_at is null
      and not private.blocked_between(p_viewer, p_owner)
      and (not p.private or private.is_following(p_viewer, p_owner))
  );
$$;

create function private.can_follow_directly(p_follower uuid, p_followee uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_follower <> p_followee
    and private.is_active(p_follower)
    and exists (select 1 from public.profiles p where p.id = p_followee and p.suspended_at is null and not p.private)
    and not private.blocked_between(p_follower, p_followee);
$$;

create function private.can_request_follow(p_requester uuid, p_target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_requester <> p_target
    and private.is_active(p_requester)
    and exists (select 1 from public.profiles p where p.id = p_target and p.suspended_at is null and p.private)
    and not private.blocked_between(p_requester, p_target)
    and not private.is_following(p_requester, p_target);
$$;

create function private.doc_owner(p_doc uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select d.owner_id from public.published_docs d where d.id = p_doc;
$$;

create function private.can_read_doc(p_viewer uuid, p_doc uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.published_docs d where d.id = p_doc and private.can_see_profile(p_viewer, d.owner_id));
$$;

-- Se comenta en documentos que están en Favoritos, y solo mientras están ahí.
create function private.can_comment(p_author uuid, p_doc uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_active(p_author) and exists (
    select 1 from public.published_docs d
    where d.id = p_doc and d.showcase_position is not null and private.can_see_profile(p_author, d.owner_id)
  );
$$;

-- 3. Disparadores -------------------------------------------------------------------------------

create function private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Al crear el perfil: la foto de la cuenta de Google y nada de suspensiones heredadas.
create function private.profile_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select coalesce(u.raw_user_meta_data ->> 'avatar_url', u.raw_user_meta_data ->> 'picture')
    into new.avatar_url
    from auth.users u where u.id = new.id;
  new.suspended_at := null;
  new.suspended_reason := null;
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$$;

-- Pasar a público deja entrar a todos los que habían pedido seguir.
create function private.profile_went_public() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.private and not new.private then
    insert into public.follows (follower_id, followee_id)
      select r.requester_id, r.target_id from public.follow_requests r
      where r.target_id = new.id and not private.blocked_between(r.requester_id, r.target_id)
      on conflict do nothing;
    delete from public.follow_requests where target_id = new.id;
  end if;
  return null;
end;
$$;

-- Seguir (o que acepten la solicitud) borra la solicitud pendiente.
create function private.follow_cleanup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.follow_requests where requester_id = new.follower_id and target_id = new.followee_id;
  return null;
end;
$$;

-- Bloquear corta todo entre las dos cuentas: seguimientos y solicitudes, en los dos sentidos.
create function private.block_cleanup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.follows
    where (follower_id = new.blocker_id and followee_id = new.blocked_id)
       or (follower_id = new.blocked_id and followee_id = new.blocker_id);
  delete from public.follow_requests
    where (requester_id = new.blocker_id and target_id = new.blocked_id)
       or (requester_id = new.blocked_id and target_id = new.blocker_id);
  return null;
end;
$$;

-- Topes de lo publicado: 500 documentos y 200 MB por persona; 50 carpetas.
create function private.check_published_limits() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
  total bigint;
begin
  select count(*), coalesce(sum(d.content_size), 0) into n, total
    from public.published_docs d where d.owner_id = new.owner_id and d.id <> new.id;
  if n >= 500 then
    raise exception 'Llegaste al máximo de 500 documentos publicados' using errcode = 'P0001';
  end if;
  if total + new.content_size > 209715200 then
    raise exception 'Llegaste al máximo de 200 MB publicados' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create function private.check_folder_limits() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.published_folders f where f.owner_id = new.owner_id) >= 50 then
    raise exception 'Podés mostrar hasta 50 carpetas' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- Dejar de mostrar una carpeta: sus documentos se despublican, salvo los que siguen en Favoritos.
create function private.unpublish_folder_docs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.published_docs where folder_id = old.id and showcase_position is null;
  update public.published_docs set folder_id = null where folder_id = old.id;
  return old;
end;
$$;

create function private.check_comment_limits() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select count(*) from public.doc_comments c where c.doc_id = new.doc_id) >= 2000 then
    raise exception 'Este documento ya tiene el máximo de comentarios' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- Un comentario borrado no guarda su texto.
create function private.comment_deleted() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.deleted_at is not null and old.deleted_at is null then
    new.body := '';
    new.anchor := null;
  end if;
  return new;
end;
$$;

create trigger profiles_defaults before insert on public.profiles for each row execute function private.profile_defaults();
create trigger profiles_touch before update on public.profiles for each row execute function private.touch_updated_at();
create trigger profiles_went_public after update of private on public.profiles for each row execute function private.profile_went_public();
create trigger profile_details_touch before update on public.profile_details for each row execute function private.touch_updated_at();
create trigger follows_cleanup after insert on public.follows for each row execute function private.follow_cleanup();
create trigger blocks_cleanup after insert on public.blocks for each row execute function private.block_cleanup();
create trigger published_folders_limits before insert on public.published_folders for each row execute function private.check_folder_limits();
create trigger published_folders_touch before update on public.published_folders for each row execute function private.touch_updated_at();
create trigger published_folders_unpublish before delete on public.published_folders for each row execute function private.unpublish_folder_docs();
create trigger published_docs_limits before insert or update of content_size, owner_id on public.published_docs for each row execute function private.check_published_limits();
create trigger published_docs_touch before update on public.published_docs for each row execute function private.touch_updated_at();
create trigger doc_comments_limits before insert on public.doc_comments for each row execute function private.check_comment_limits();
create trigger doc_comments_deleted before update on public.doc_comments for each row execute function private.comment_deleted();
create trigger app_config_touch before update on public.app_config for each row execute function private.touch_updated_at();

-- 4. Funciones que llama la app ------------------------------------------------------------------

-- Seguidores y seguidos (sin contar cuentas suspendidas).
create function public.follow_counts(p_user uuid) returns table (followers integer, following integer)
language sql stable security definer set search_path = '' as $$
  select
    (select count(*)::integer from public.follows f join public.profiles u on u.id = f.follower_id
      where f.followee_id = p_user and u.suspended_at is null),
    (select count(*)::integer from public.follows f join public.profiles u on u.id = f.followee_id
      where f.follower_id = p_user and u.suspended_at is null);
$$;

-- Suspender o reactivar una cuenta: solo la administradora.
create function public.admin_set_suspended(p_user uuid, p_suspended boolean, p_reason text default '') returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_admin() then
    raise exception 'Solo la cuenta administradora puede hacer esto' using errcode = '42501';
  end if;
  if p_user = (select auth.uid()) then
    raise exception 'No podés suspender tu propia cuenta' using errcode = 'P0001';
  end if;
  update public.profiles
    set suspended_at = case when p_suspended then now() else null end,
        suspended_reason = case when p_suspended then left(coalesce(p_reason, ''), 300) else null end
    where id = p_user;
  if p_suspended then
    update public.reports set status = 'resolved', resolved_at = now(), resolved_by = (select auth.uid())
      where target_id = p_user and status = 'open';
  end if;
end;
$$;

-- 5. Row Level Security ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.profile_details enable row level security;
alter table public.linked_accounts enable row level security;
alter table public.follows enable row level security;
alter table public.follow_requests enable row level security;
alter table public.blocks enable row level security;
alter table public.published_folders enable row level security;
alter table public.published_docs enable row level security;
alter table public.doc_comments enable row level security;
alter table public.reports enable row level security;
alter table public.app_config enable row level security;
alter table private.admins enable row level security;

-- Perfiles: nombre, usuario, foto, banner y fondo. Quien bloqueó sigue viendo a quién bloqueó; la
-- cuenta bloqueada no ve a quien la bloqueó. Las suspendidas solo las ven ellas y la administradora.
create policy "perfiles visibles" on public.profiles for select to authenticated
  using (
    id = (select auth.uid())
    or private.is_admin()
    or (suspended_at is null and (not private.blocked_between((select auth.uid()), id) or private.has_blocked((select auth.uid()), id)))
  );
create policy "crear el propio perfil" on public.profiles for insert to authenticated
  with check (id = (select auth.uid()));
create policy "cambiar el propio perfil" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "bio de perfiles que se pueden ver" on public.profile_details for select to authenticated
  using (private.can_see_profile((select auth.uid()), user_id));
create policy "crear la propia bio" on public.profile_details for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "cambiar la propia bio" on public.profile_details for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy "cuentas vinculadas visibles" on public.linked_accounts for select to authenticated
  using (user_id = (select auth.uid()) or (shown and private.can_see_profile((select auth.uid()), user_id)));
create policy "mostrar u ocultar las propias" on public.linked_accounts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "desvincular las propias" on public.linked_accounts for delete to authenticated
  using (user_id = (select auth.uid()));

-- Listas de seguidores y seguidos: las de quien se puede ver.
create policy "seguimientos visibles" on public.follows for select to authenticated
  using (
    follower_id = (select auth.uid()) or followee_id = (select auth.uid())
    or private.can_see_profile((select auth.uid()), followee_id)
    or private.can_see_profile((select auth.uid()), follower_id)
  );
-- Seguir a un perfil público, o aceptar a quien pidió seguir el propio perfil privado.
create policy "seguir o aceptar" on public.follows for insert to authenticated
  with check (
    (follower_id = (select auth.uid()) and private.can_follow_directly(follower_id, followee_id))
    or (followee_id = (select auth.uid()) and private.has_requested(follower_id, followee_id) and not private.blocked_between(follower_id, followee_id))
  );
-- Dejar de seguir, o sacar a alguien de los propios seguidores.
create policy "dejar de seguir o sacar" on public.follows for delete to authenticated
  using (follower_id = (select auth.uid()) or followee_id = (select auth.uid()));

create policy "solicitudes propias" on public.follow_requests for select to authenticated
  using (requester_id = (select auth.uid()) or target_id = (select auth.uid()));
create policy "pedir seguir un perfil privado" on public.follow_requests for insert to authenticated
  with check (requester_id = (select auth.uid()) and private.can_request_follow(requester_id, target_id));
create policy "retirar o rechazar" on public.follow_requests for delete to authenticated
  using (requester_id = (select auth.uid()) or target_id = (select auth.uid()));

create policy "a quién bloqueé" on public.blocks for select to authenticated
  using (blocker_id = (select auth.uid()));
create policy "bloquear" on public.blocks for insert to authenticated
  with check (blocker_id = (select auth.uid()));
create policy "desbloquear" on public.blocks for delete to authenticated
  using (blocker_id = (select auth.uid()));

create policy "carpetas de perfiles que se pueden ver" on public.published_folders for select to authenticated
  using (private.can_see_profile((select auth.uid()), owner_id));
create policy "publicar carpetas propias" on public.published_folders for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "cambiar carpetas propias" on public.published_folders for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "despublicar carpetas propias" on public.published_folders for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "documentos de perfiles que se pueden ver" on public.published_docs for select to authenticated
  using (private.can_see_profile((select auth.uid()), owner_id));
create policy "publicar documentos propios" on public.published_docs for insert to authenticated
  with check (owner_id = (select auth.uid()));
create policy "cambiar documentos propios" on public.published_docs for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "despublicar documentos propios" on public.published_docs for delete to authenticated
  using (owner_id = (select auth.uid()));

create policy "comentarios de documentos que se pueden leer" on public.doc_comments for select to authenticated
  using (private.can_read_doc((select auth.uid()), doc_id));
create policy "comentar en Favoritos" on public.doc_comments for insert to authenticated
  with check (author_id = (select auth.uid()) and private.can_comment((select auth.uid()), doc_id));
-- Borra el autor, el dueño del documento o la administradora (borrar = marcar deleted_at).
create policy "borrar comentarios" on public.doc_comments for update to authenticated
  using (author_id = (select auth.uid()) or private.doc_owner(doc_id) = (select auth.uid()) or private.is_admin())
  with check (deleted_at is not null);

create policy "reportes propios o de la administradora" on public.reports for select to authenticated
  using (reporter_id = (select auth.uid()) or private.is_admin());
create policy "reportar" on public.reports for insert to authenticated
  with check (reporter_id = (select auth.uid()) and private.is_active(reporter_id));
create policy "cerrar reportes" on public.reports for update to authenticated
  using (private.is_admin()) with check (private.is_admin());

create policy "ajustes de la app" on public.app_config for select to anon, authenticated
  using (true);

-- 6. Permisos explícitos (por columna donde hace falta) ----------------------------------------

revoke all on public.profiles, public.profile_details, public.linked_accounts, public.follows, public.follow_requests,
  public.blocks, public.published_folders, public.published_docs, public.doc_comments, public.reports, public.app_config
  from public, anon, authenticated;
grant all on public.profiles, public.profile_details, public.linked_accounts, public.follows, public.follow_requests,
  public.blocks, public.published_folders, public.published_docs, public.doc_comments, public.reports, public.app_config
  to service_role;
revoke all on private.admins from public, anon, authenticated;

grant select on public.profiles to authenticated;
grant insert (id, username, display_name, avatar_key, banner_key, banner_color, background_key, background_color, private)
  on public.profiles to authenticated;
grant update (username, display_name, avatar_key, banner_key, banner_color, background_key, background_color, private)
  on public.profiles to authenticated;

grant select on public.profile_details to authenticated;
grant insert (user_id, bio) on public.profile_details to authenticated;
grant update (bio) on public.profile_details to authenticated;

-- account_id (el id de Steam o Discord) no se muestra: solo sirve para que no se repita.
grant select (user_id, provider, account_name, account_url, avatar_url, shown, verified_at) on public.linked_accounts to authenticated;
grant update (shown) on public.linked_accounts to authenticated;
grant delete on public.linked_accounts to authenticated;

grant select, delete on public.follows to authenticated;
grant insert (follower_id, followee_id) on public.follows to authenticated;
grant select, delete on public.follow_requests to authenticated;
grant insert (requester_id, target_id) on public.follow_requests to authenticated;
grant select, delete on public.blocks to authenticated;
grant insert (blocker_id, blocked_id) on public.blocks to authenticated;

grant select, delete on public.published_folders to authenticated;
grant insert (owner_id, local_id, name, cover_key, position) on public.published_folders to authenticated;
grant update (name, cover_key, position) on public.published_folders to authenticated;

grant select, delete on public.published_docs to authenticated;
grant insert (owner_id, local_id, folder_id, showcase_position, title, ext, content_key, content_size, cover_key, content_updated_at)
  on public.published_docs to authenticated;
grant update (folder_id, showcase_position, title, ext, content_key, content_size, cover_key, content_updated_at)
  on public.published_docs to authenticated;

grant select on public.doc_comments to authenticated;
grant insert (doc_id, author_id, parent_id, body, anchor) on public.doc_comments to authenticated;
grant update (deleted_at) on public.doc_comments to authenticated;

grant select on public.reports to authenticated;
grant insert (reporter_id, target_id, comment_id, reason, details, snapshot) on public.reports to authenticated;
grant update (status, resolved_at, resolved_by) on public.reports to authenticated;

grant select on public.app_config to anon, authenticated;

-- Las funciones de las reglas: las usa «authenticated» al evaluar las políticas.
revoke execute on all functions in schema private from public, anon;
grant execute on function
  private.is_admin(), private.has_blocked(uuid, uuid), private.blocked_between(uuid, uuid), private.is_following(uuid, uuid),
  private.has_requested(uuid, uuid), private.is_active(uuid), private.can_see_profile(uuid, uuid),
  private.can_follow_directly(uuid, uuid), private.can_request_follow(uuid, uuid), private.doc_owner(uuid),
  private.can_read_doc(uuid, uuid), private.can_comment(uuid, uuid)
  to authenticated, service_role;

revoke execute on function public.follow_counts(uuid), public.admin_set_suspended(uuid, boolean, text) from public, anon;
grant execute on function public.follow_counts(uuid), public.admin_set_suspended(uuid, boolean, text) to authenticated, service_role;
