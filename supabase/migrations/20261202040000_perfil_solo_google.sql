-- Una cuenta de Miiseik se crea entrando con Google (decisión del usuario, 1-dic). Supabase sigue
-- aceptando usuarios con correo y contraseña (viene así y el usuario prefirió no tocarlo), pero sin
-- Google no hay perfil, y sin perfil no hay nada de lo social: todas las tablas apuntan a profiles.
alter policy "crear el propio perfil" on public.profiles
  with check (
    id = (select auth.uid())
    and coalesce(((select auth.jwt()) -> 'app_metadata' -> 'providers') ? 'google', false)
  );
