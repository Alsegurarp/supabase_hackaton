# AGENTS.md — Specifications & Execution Blueprint (v2 - Mascot & Claude AI Included)
## Project: AutomateTheGrid (Rogue-like Automation Game)

This document contains the complete specification, architecture, database schemas, rules, visual guidelines, mascot integration, and step-by-step execution plan for an AI CLI Agent to build and deploy **AutomateTheGrid** in production.

---

## 1. Project Overview & Tech Stack

* **Game Concept**: A "The Farmer Was Replaced"-style automation game where players program a cute pixel-art slime bot using **Drag & Drop visual blocks** (or **Natural Language AI Prompts via Claude**) to navigate a sequence of 10 dungeon grid levels.
* **Core Genre**: Rogue-like strategy & code automation with real-time multiplayer leaderboard and active presence.
* **Target Build Time**: 1 Hour MVP.
* **Frontend Stack**: Single-page application (HTML5, CSS3, JavaScript ES6+, HTML5 Canvas 2D API, Supabase JS SDK v2 via CDN).
* **Backend Stack**: **Supabase** (Auth, PostgreSQL DB, Row Level Security, Realtime Broadcast & Presence, Edge Functions for Claude AI).
* **Deployment Target**: Vercel, Netlify, or GitHub Pages.

---

## 2. Mascot Integration (`mascota_spritesheet_x4.png`)

### Sprite Character Profile
* **Character Name**: **ByteSlime** (Slime Verde Neón).
* **Visual Style**: Cute 16-bit pixel-art slime with expressive eyes, mint green/cyan body (`#20d090` / `#00ffcc`), dark outline (`#103020`), and top-left specular highlight.
* **Spritesheet Specs**:
  * **File**: `mascota_spritesheet_x4.png`
  * **Layout**: 3 Columns $\times$ 4 Rows (12 frames total).
  * **Row 1 (Frames 0-2)**: Downward / Front-facing view (Idle squish animation).
  * **Row 2 (Frames 3-5)**: Upward / Back-facing view.
  * **Row 3 (Frames 6-8)**: Left-facing profile view.
  * **Row 4 (Frames 9-11)**: Right-facing profile view.

### Canvas Direction & Animation Mapping
In the Canvas engine, direction heading `botDir` maps to the corresponding spritesheet row:

```javascript
// botDir: 0 = Right, 1 = Down, 2 = Left, 3 = Up
const SPRITE_ROWS = {
  0: 3, // Right (Row index 3 -> 4th row)
  1: 0, // Down (Row index 0 -> 1st row)
  2: 2, // Left (Row index 2 -> 3rd row)
  3: 1  // Up (Row index 1 -> 2nd row)
};

// Frame rendering function snippet
function drawSlimeBot(ctx, x, y, size, dir, animFrame) {
  const spriteWidth = mascotImage.width / 3;
  const spriteHeight = mascotImage.height / 4;
  const row = SPRITE_ROWS[dir];
  const col = animFrame % 3; // 0, 1, 2 frame oscillation

  ctx.drawImage(
    mascotImage,
    col * spriteWidth, row * spriteHeight, spriteWidth, spriteHeight,
    x * size, y * size, size, size
  );
}
```

### Animation State Behaviors
1. **Idle / Thinking**: Oscillates frames 0 $\rightarrow$ 1 $\rightarrow$ 2 continuously while idle in the grid.
2. **Moving**: Smoothly interpolates position $(x, y)$ between tiles while cycling animation frames.
3. **Collision / Wall Hit (-5 Pts)**: Triggers a red flash overlay (`filter: drop-shadow(0 0 8px red)` or tint) and squishes down to frame 2 for impact feedback.
4. **Victory / Level Clear**: Triggers a rapid jumping animation with a cyan-gold glowing aura.

---

## 3. Supabase Setup & Complete SQL Schema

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

## 4. Game Rules & Rogue-like Mechanics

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

## 5. Visual Aesthetics & UI Design (16-bit Dungeon Style)

Based on reference image `mapa_vampire_priest_16bit.png`:

* **Color Palette**:
  * Grid background / floor tiles: Dark slate stone `#181820` and `#22222e` with fine subtle grid borders (`#2d2d3d`).
  * Walls & Obstacles: Beveled dark stone blocks with dark shadows (`#0f0f14`).
  * Start Tile: Glowing blue neon marker (`#00a8ff`).
  * Exit / Goal Portal: Pulsing cyan-gold portal (`#00ffcc` / `#ffcc00`).
  * Bot / Automaton: Animated **ByteSlime** sprite (`mascota_spritesheet_x4.png`) with directional orientation.
* **UI Structure**:
  * **Left Panel**: Drag & Drop Block Toolkit + AI Prompt Bar + Execution Control (`▶ Run Script`, `⏹ Reset`).
  * **Center Panel**: Canvas 2D Grid map + Live HUD Counters (`Level: X/10`, `Level Pts`, `Total Pts`, `Steps: X / 2M`).
  * **Right Panel**: Auth User Badge + Realtime Live Competitor Dashboard & Leaderboard.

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

1. **Step 1 — Grid & ByteSlime Inspection**: Highlight the Canvas Grid, Start Tile, ByteSlime mascot, and Exit Portal.
2. **Step 2 — Building Code / Prompting AI**: Show how to drag `Avanzar 1 Casilla` or write a prompt in the AI Assistant box.
3. **Step 3 — Run & Realtime**: Highlight the `▶ Run` button and explain that scores sync live to Supabase.
