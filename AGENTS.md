# AGENTS.md — Specifications & Execution Blueprint
## Project: AutomateTheGrid (Rogue-like Automation Game)

This document contains the complete specification, architecture, database schemas, rules, visual guidelines, and step-by-step execution plan for an AI CLI Agent to build and deploy **AutomateTheGrid** in production.

---

## 1. Project Overview & Tech Stack

* **Game Concept**: A "The Farmer Was Replaced"-style automation game where players program a bot using **Drag & Drop visual blocks** to navigate a sequence of 10 dungeon grid levels.
* **Core Genre**: Rogue-like strategy & code automation with real-time multiplayer leaderboard and active presence.
* **Target Build Time**: 1 Hour MVP.
* **Frontend Stack**: Single-page application (HTML5, CSS3, JavaScript ES6+, HTML5 Canvas 2D API, Supabase JS SDK v2 via CDN).
* **Backend Stack**: **Supabase** (Auth, PostgreSQL DB, Row Level Security, Realtime Broadcast & Presence).
* **Deployment Target**: Vercel, Netlify, or GitHub Pages.

---

## 2. Supabase Setup & Complete SQL Schema

The CLI Agent must execute the following SQL migration script in Supabase to set up Auth, Tables, Row Level Security (RLS), and Realtime Publications.

```sql
-- ========================================================
-- 1. EXTENSIONS
-- ========================================================
create extension if not exists "uuid-ossp";

-- ========================================================
-- 2. PUBLIC PROFILES TABLE (Linked to auth.users)
-- ========================================================
create table public.profiles (
  id uuid references auth.users(id) on delete cascade primary key,
  username text unique not null,
  avatar_url text,
  created_at timestamp with time zone default now(),
  updated_at timestamp with time zone default now()
);

alter table public.profiles enable row level security;

create policy "Profiles visible by authenticated users"
  on public.profiles for select
  to authenticated
  using (true);

create policy "Users can insert their own profile"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

create policy "Users can update their own profile"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id);

-- ========================================================
-- 3. AUTOMATIC PROFILE TRIGGER ON SIGNUP
-- ========================================================
create or replace function public.handle_new_user()
returns trigger as $$
begin
  insert into public.profiles (id, username)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'username', split_part(new.email, '@', 1))
  );
  return new;
end;
$$ language plpgsql security definer;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ========================================================
-- 4. LEADERBOARD TABLE (Final Runs & Top Scores)
-- ========================================================
create table public.leaderboard (
  id uuid default gen_random_uuid() primary key,
  user_id uuid references public.profiles(id) on delete cascade not null,
  username text not null,
  puntaje_total integer not null default 0,
  nivel_maximo integer not null default 1,
  created_at timestamp with time zone default now()
);

alter table public.leaderboard enable row level security;

create policy "Authenticated users can read leaderboard"
  on public.leaderboard for select
  to authenticated
  using (true);

create policy "Users can insert only their own run score"
  on public.leaderboard for insert
  to authenticated
  with check (auth.uid() = user_id);

create index idx_leaderboard_puntaje 
  on public.leaderboard (puntaje_total desc, nivel_maximo desc);

-- ========================================================
-- 5. REALTIME LIVE PLAYER SESSIONS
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

alter table public.player_sessions enable row level security;

create policy "Authenticated users can view live sessions"
  on public.player_sessions for select
  to authenticated
  using (true);

create policy "Users can update their own session state"
  on public.player_sessions for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ========================================================
-- 6. ENABLE SUPABASE REALTIME
-- ========================================================
alter publication supabase_realtime add table public.leaderboard;
alter publication supabase_realtime add table public.player_sessions;
```

---

## 3. Game Rules & Rogue-like Mechanics

### Dual Scoring System
1. **`puntaje_del_current_level`**:
   * Reset to `0` at the start of each level.
   * **Collision Penalty**: Subtracted by **5 points** whenever the bot hits a wall or grid boundary.
   * **Instant Failure Threshold**: If `puntaje_del_current_level` reaches **-5 points** (1st wall collision), the run fails immediately.
2. **`puntaje_total`**:
   * Cumulative total points for the current active run.
   * Upon completing a level successfully:
     $$\text{Puntos Ganados} = \text{Bonus Base Nivel} + ((2 \times M - \text{Pasos Utilizados}) \times 10)$$
     Where $M$ is the optimal steps for the level.
   * This score is added to `puntaje_total`, and `puntaje_del_current_level` resets to `0` for the next level.

### Action / Step Budget Limit
* Each level has an optimal step budget $M$.
* **Max Allowed Actions** = $2 \times M$.
* If the bot performs more than $2 \times M$ actions without reaching the exit, the level fails automatically due to infinite loop or path inefficiency.

### Rogue-like Permadeath
* Players progress through 10 linear levels (Level 1 $\rightarrow$ Level 10).
* **Failure Condition**: Any wall collision (-5 pts) OR exceeding $2 \times M$ actions triggers **Game Over**.
* **Permadeath Reset**: On Game Over, the user is reset to **Level 1**, `puntaje_total = 0`, and `puntaje_del_current_level = 0`. The final run result is submitted to `public.leaderboard`.

---

## 4. Visual Aesthetics & UI Design (16-bit Dungeon Style)

Based on reference image `mapa_vampire_priest_16bit.png`:

* **Color Palette**:
  * Grid background / floor tiles: Dark slate stone `#181820` and `#22222e` with fine subtle grid borders (`#2d2d3d`).
  * Walls & Obstacles: Beveled dark stone blocks with dark shadows (`#0f0f14`).
  * Start Tile: Glowing blue neon marker (`#00a8ff`).
  * Exit / Goal Portal: Pulsing cyan-gold portal (`#00ffcc` / `#ffcc00`).
  * Bot / Automaton: High-contrast cyan neon avatar (`#00ffcc`) with a directional directional pointer (North, East, South, West).
* **UI Structure**:
  * **Left Panel**: Drag & Drop Block Toolkit + Execution Control (`▶ Executing...`, `⏹ Reset`).
  * **Center Panel**: Canvas 2D Grid map + Live HUD Counters (`Level: X/10`, `Level Pts`, `Total Pts`, `Steps: X / 2M`).
  * **Right Panel**: Auth User Badge + Realtime Live Competitor Dashboard & Leaderboard.

---

## 5. Visual Drag & Drop Block Specification

Players build program logic by dragging visual cards into an execution sequence box:

| Block Type | Block Name | Parameters / Behavior | Action Cost |
| :--- | :--- | :--- | :--- |
| **Action** | `Avanzar 1 Casilla` | Moves bot 1 tile forward in current heading. | 1 step |
| **Action** | `Girar a la Derecha` | Rotates orientation 90° clockwise. | 1 step |
| **Action** | `Girar a la Izquierda` | Rotates orientation 90° counter-clockwise. | 1 step |
| **Control** | `Repetir [N] veces` | Loops internal block sequence $N$ times ($1 \le N \le 10$). | 0 steps (inner actions cost 1) |
| **Control** | `Mientras (No en Meta)` | Loops internal sequence until bot lands on Goal tile. | 0 steps |
| **Sensor/Cond**| `Si (Pared Enfrente)` | Evaluates `bot.isBlocked()`. Executes `then` container. | 0 steps |

---

## 6. The 10-Level Progression Blueprint

| Level | Name | Grid Size | Optimal $M$ | Max Allowed ($2M$) | Algorithmic Concept |
| :---: | :--- | :---: | :---: | :---: | :--- |
| **1** | **El Corredor Inicial** | $5 \times 5$ | **4** | **8** | Straight line movement. |
| **2** | **La Esquina en L** | $5 \times 5$ | **8** | **16** | Basic rotation & forward steps. |
| **3** | **El Pasadizo Largo** | $7 \times 7$ | **6** | **12** | Introduction to `Repetir [N] veces` loops. |
| **4** | **Pared Frontal** | $6 \times 6$ | **7** | **14** | Obstacle evasion using `Si (Pared Enfrente)`. |
| **5** | **Escalera Zig-Zag** | $7 \times 7$ | **12** | **24** | Combining loops + sensors for staircase patterns. |
| **6** | **Fondo de Saco** | $7 \times 7$ | **14** | **28** | Dead-end detection and path redirection. |
| **7** | **La Espiral Interior** | $8 \times 8$ | **18** | **36** | Concentric wall navigation. |
| **8** | **Campo de Obstáculos** | $8 \times 8$ | **20** | **40** | Wall-follower algorithm (right-hand rule). |
| **9** | **El Serpentín con Atajos** | $9 \times 9$ | **24** | **48** | Path optimization with lateral sensors. |
| **10** | **El Algoritmo Maestro** | $10 \times 10$ | **30** | **60** | Complex final maze requiring generic solver logic. |

---

## 7. Guided Onboarding Tour Workflow

For new players, trigger an interactive pop-up overlay (3 steps):

1. **Step 1 — Grid Inspection**: Highlight the Canvas Grid, Start Tile, and Exit Portal.
2. **Step 2 — Building Code**: Show how to drag `Avanzar 1 Casilla` into the workspace panel.
3. **Step 3 — Run & Realtime**: Highlight the `▶ Run` button and explain that scores sync live to Supabase.

---

## 8. Step-by-Step CLI Agent Execution Plan

The CLI Agent must follow this sequence to generate the code:

1. **DB Setup**: Apply the SQL schema provided in Section 2 to Supabase.
2. **Frontend Initialization**: Create `index.html` with full CSS styling (16-bit dark theme) and HTML structure.
3. **Supabase Client Init**:
   ```javascript
   const supabaseUrl = 'YOUR_SUPABASE_URL';
   const supabaseKey = 'YOUR_SUPABASE_ANON_KEY';
   const supabase = window.supabase.createClient(supabaseUrl, supabaseKey);
   ```
4. **Auth Flow Implementation**:
   * Implement Sign In / Sign Up modals.
   * Render player username badge upon successful session establishment.
5. **Canvas Grid Engine**:
   * Render 16-bit tiles, start tile, goal tile, walls, and animated bot pointer.
6. **Drag & Drop Block Engine**:
   * Implement UI for dragging blocks from toolbox to timeline array.
   * Convert block array to executable JavaScript `async/await` script.
7. **Execution & Evaluation Loop**:
   * Execute steps with `setTimeout` delay for visual animation.
   * Evaluate wall collisions (-5 pts $\rightarrow$ Game Over) and max steps ($>2M \rightarrow$ Game Over).
8. **Realtime Sync**:
   * Subscribe to `leaderboard` (`postgres_changes`) for real-time ranking updates.
   * Subscribe to `player_sessions` or Supabase Presence for live competitor activity.
9. **Deploy**:
   * Deploy `index.html` to Vercel/Netlify/GitHub Pages.
