-- Favoritos y carpetas mostradas en la nube (app 0.3.2). La app de cada PC publica lo que la
-- persona muestra en su perfil con un solo pedido «insertar o actualizar» (upsert) por tabla.

-- 1. Reordenar Favoritos (dos documentos que se cambian de lugar) en un solo pedido: la posición
--    única se comprueba al final de la transacción, no fila por fila.
alter table public.published_docs drop constraint published_docs_owner_id_showcase_position_key;
alter table public.published_docs add constraint published_docs_owner_id_showcase_position_key
  unique (owner_id, showcase_position) deferrable initially deferred;

-- 2. El upsert de PostgREST también escribe las columnas de la clave (owner_id, local_id) al
--    actualizar. Las políticas siguen exigiendo que el dueño sea quien publica
--    (owner_id = auth.uid() antes y después), así que nadie publica en nombre de otro.
grant update (owner_id, local_id) on public.published_folders to authenticated;
grant update (owner_id, local_id) on public.published_docs to authenticated;

-- 3. Comentar, como en la app: en cualquier documento que el dueño muestra en su perfil
--    (Favoritos o una carpeta mostrada), no solo en Favoritos.
create or replace function private.can_comment(p_author uuid, p_doc uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_active(p_author) and exists (
    select 1 from public.published_docs d
    where d.id = p_doc and private.can_see_profile(p_author, d.owner_id)
  );
$$;
