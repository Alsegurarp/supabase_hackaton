Aquí tienes la declaración de tablas, políticas de seguridad (RLS), disparadores de autenticación y configuración de **Supabase Realtime** lista para ser ejecutada por tu agente CLI o directamente en el SQL Editor de Supabase.

---

### 📄 Script de Migración SQL para Supabase

```
-- ========================================================
-- 1. EXTENSIONES
-- ========================================================
create extension if not exists "uuid-ossp";

-- ========================================================
-- 2. TABLA DE PERFILES (Vinculada a Supabase Auth)
-- ========================================================
create table public.profiles (
  id uuid references auth.users(id) on delete cascade primary key,
  username text unique not null,
  avatar_url text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

-- Habilitar RLS en profiles
alter table public.profiles enable row level security;

-- Políticas de RLS para profiles
create policy "Los perfiles son visibles por cualquier usuario autenticado"
  on public.profiles for select
  to authenticated
  using (true);

create policy "Los usuarios pueden crear su propio perfil"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

create policy "Los usuarios pueden actualizar su propio perfil"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id);

-- ========================================================
-- 3. TRIGGER AUTOMÁTICO PARA NUEVOS USUARIOS
-- ========================================================
-- Crea un perfil automático al registrarse en Supabase Auth
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, username)
  values (
    new.id,
    coalesce(new.raw_user_meta_data-&gt;&gt;'username', split_part(new.email, '@', 1))
  );
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ========================================================
-- 4. TABLA DE LEADERBOARD &amp; HISTORIAL DE RUNS (Rogue-like)
-- ========================================================
create table public.leaderboard (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references public.profiles(id) on delete cascade not null,
  username text not null,
  puntaje_total integer not null default 0,
  nivel_maximo integer not null default 1,
  created_at timestamp with time zone default now()
);

-- Habilitar RLS en leaderboard
alter table public.leaderboard enable row level security;

-- Políticas de RLS para leaderboard
create policy "Cualquier usuario autenticado puede ver la tabla de clasificaciones"
  on public.leaderboard for select
  to authenticated
  using (true);

create policy "Los usuarios solo pueden registrar sus propios puntajes"
  on public.leaderboard for insert
  to authenticated
  with check (auth.uid() = user_id);

-- Índice para consultas rápidas del Top Ranking
create index idx_leaderboard_puntaje 
  on public.leaderboard (puntaje_total desc, nivel_maximo desc);

-- ========================================================
-- 5. TABLA DE ESTADO DE PARTIDA EN VIVO (Realtime Active Session)
-- ========================================================
create table public.player_sessions (
  user_id uuid references public.profiles(id) on delete cascade primary key,
  username text not null,
  current_level integer not null default 1,
  puntaje_del_current_level integer not null default 0,
  puntaje_total integer not null default 0,
  is_playing boolean not null default true,
  updated_at timestamp with time zone default now()
);

-- Habilitar RLS en player_sessions
alter table public.player_sessions enable row level security;

create policy "Cualquiera autenticado puede ver el estado de los jugadores en vivo"
  on public.player_sessions for select
  to authenticated
  using (true);

create policy "Los usuarios solo pueden actualizar su propio estado de juego"
  on public.player_sessions for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ========================================================
-- 6. PUBLICACIÓN DE REALTIME EN SUPABASE
-- ========================================================
-- Habilitar la transmisión en tiempo real para las tablas clave
alter publication supabase_realtime add table public.leaderboard;
alter publication supabase_realtime add table public.player_sessions;
```