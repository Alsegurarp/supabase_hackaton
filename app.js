// ============ AutomateTheGrid — app ============
const SUPABASE_URL = 'https://eizymmbgforyuizpaqjr.supabase.co';
const SUPABASE_KEY = 'sb_publishable_cDixEr6x5XYYl2LoQ-qicw_Zexi9Oyz';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ---------------- Estado ----------------
const state = {
  user: null, username: null,
  levelIdx: 0, levelPts: 0, total: 0, steps: 0,
  bot: null, running: false, abort: false,
  program: [],
};
let L = LEVELS[0];
let nextId = 1;
const onlineIds = new Set();

// ---------------- Auth ----------------
let authMode = 'signin';
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  authMode = t.dataset.mode;
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === t));
  $('authUsername').classList.toggle('hidden', authMode !== 'signup');
  $('authSubmit').textContent = authMode === 'signup' ? 'Crear cuenta' : 'Entrar';
  $('authMsg').textContent = '';
});

$('authForm').onsubmit = async (e) => {
  e.preventDefault();
  const email = $('authEmail').value.trim(), password = $('authPassword').value;
  $('authMsg').textContent = '...';
  let res;
  if (authMode === 'signup') {
    const username = $('authUsername').value.trim() || email.split('@')[0];
    res = await sb.auth.signUp({ email, password, options: { data: { username } } });
    if (!res.error && !res.data.session) { $('authMsg').textContent = 'Revisa tu email para confirmar la cuenta.'; return; }
  } else {
    res = await sb.auth.signInWithPassword({ email, password });
  }
  $('authMsg').textContent = res.error ? res.error.message : '';
};

// OAuth (GitHub / Google) vía Supabase Auth: redirige al proveedor y vuelve aquí con la sesión
document.querySelectorAll('.btn.oauth').forEach(btn => btn.onclick = async () => {
  $('authMsg').textContent = 'Redirigiendo...';
  const { error } = await sb.auth.signInWithOAuth({
    provider: btn.dataset.provider,
    options: { redirectTo: location.origin + location.pathname },
  });
  if (error) $('authMsg').textContent = error.message;
});
// Errores devueltos por el proveedor en la URL (?error_description=... o #error_description=...)
{
  const params = new URLSearchParams(location.search + '&' + location.hash.slice(1));
  if (params.get('error_description')) {
    $('authMsg').textContent = 'Error de login: ' + params.get('error_description');
    history.replaceState(null, '', location.pathname);
  }
}

sb.auth.onAuthStateChange((_evt, session) => {
  // Evitar llamadas a supabase dentro del callback (deadlock conocido)
  setTimeout(() => handleSession(session), 0);
});

async function handleSession(session) {
  if (!session) {
    state.user = null;
    $('authModal').classList.remove('hidden');
    $('userBadge').classList.add('hidden');
    return;
  }
  if (state.user?.id === session.user.id) return;
  state.user = session.user;
  const { data: prof } = await sb.from('profiles').select('username, avatar_url').eq('id', state.user.id).single();
  state.username = prof?.username || (session.user.email || 'player').split('@')[0];
  const provider = session.user.app_metadata?.provider || 'email';
  $('authModal').classList.add('hidden');
  $('userBadge').classList.remove('hidden');
  const avatar = prof?.avatar_url && /^https:\/\//.test(prof.avatar_url) ? `<img src="${esc(prof.avatar_url)}" alt="" referrerpolicy="no-referrer">` : '👤';
  $('userBadge').innerHTML = `${avatar} ${esc(state.username)} <span class="meta" title="Proveedor de Supabase Auth">· ${esc(provider)}</span> <button id="logoutBtn">salir</button>`;
  if (location.hash.includes('access_token')) history.replaceState(null, '', location.pathname);
  $('logoutBtn').onclick = async () => { await syncSession(false); await sb.auth.signOut(); location.reload(); };

  // Retomar run en curso si existe
  const { data: s } = await sb.from('player_sessions').select('*').eq('user_id', state.user.id).maybeSingle();
  if (s && s.is_playing) { state.levelIdx = Math.min(s.current_level - 1, LEVELS.length - 1); state.total = s.puntaje_total; }
  loadLevel(state.levelIdx);
  syncSession(true);
  startRealtime();
  if (!localStorage.getItem('atg_tour_done')) startTour();
}

// ---------------- Realtime ----------------
let realtimeStarted = false;
async function startRealtime() {
  if (realtimeStarted) return; realtimeStarted = true;
  refreshLeaderboard(); refreshLive();
  sb.channel('db-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'leaderboard' }, refreshLeaderboard)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'player_sessions' }, refreshLive)
    .subscribe();

  const presence = sb.channel('lobby', { config: { presence: { key: state.user.id } } });
  presence.on('presence', { event: 'sync' }, () => {
    onlineIds.clear();
    Object.keys(presence.presenceState()).forEach(k => onlineIds.add(k));
    refreshLive();
  }).subscribe(async (status) => {
    if (status === 'SUBSCRIBED') await presence.track({ username: state.username, at: Date.now() });
  });
}

async function refreshLeaderboard() {
  const { data } = await sb.from('leaderboard').select('username,puntaje_total,nivel_maximo,user_id')
    .order('puntaje_total', { ascending: false }).order('nivel_maximo', { ascending: false }).limit(10);
  $('leaderList').innerHTML = (data || []).map(r =>
    `<li class="${r.user_id === state.user?.id ? 'me' : ''}"><span class="name">${esc(r.username)}</span><span class="meta">N${r.nivel_maximo}</span><b>${r.puntaje_total}</b></li>`
  ).join('') || '<li class="empty">Sin runs aún</li>';
}

let liveTimer = null;
function refreshLive() { clearTimeout(liveTimer); liveTimer = setTimeout(_refreshLive, 150); }
async function _refreshLive() {
  const { data } = await sb.from('player_sessions').select('*').eq('is_playing', true)
    .order('puntaje_total', { ascending: false }).limit(20);
  const rows = (data || []).filter(r => onlineIds.has(r.user_id) || r.user_id === state.user?.id);
  $('liveList').innerHTML = rows.map(r =>
    `<li class="${r.user_id === state.user?.id ? 'me' : ''}"><span class="name"><span class="dot"></span>${esc(r.username)}</span><span class="meta">N${r.current_level} · ${r.puntaje_del_current_level}</span><b>${r.puntaje_total}</b></li>`
  ).join('') || '<li class="empty">Nadie jugando</li>';
}

async function syncSession(isPlaying = true) {
  if (!state.user) return;
  const { error } = await sb.from('player_sessions').upsert({
    user_id: state.user.id, username: state.username,
    current_level: state.levelIdx + 1,
    puntaje_del_current_level: state.levelPts,
    puntaje_total: state.total,
    is_playing: isPlaying,
    updated_at: new Date().toISOString(),
  });
  if (error) log('Sync error: ' + error.message, 'bad');
}

async function submitRun(nivelMax) {
  const { error } = await sb.from('leaderboard').insert({
    user_id: state.user.id, username: state.username,
    puntaje_total: state.total, nivel_maximo: nivelMax,
  });
  if (error) log('Error guardando run: ' + error.message, 'bad');
}

// ---------------- Nivel / Canvas ----------------
const canvas = $('grid'), ctx = canvas.getContext('2d');

function loadLevel(i) {
  state.levelIdx = i; L = LEVELS[i];
  state.levelPts = 0; state.steps = 0;
  state.bot = { x: L.start.x, y: L.start.y, d: L.dir };
  $('levelName').textContent = `Nivel ${i + 1}: ${L.name} — ${L.concept}`;
  updateHud();
}
function resetBot() { state.bot = { x: L.start.x, y: L.start.y, d: L.dir }; state.steps = 0; state.levelPts = 0; updateHud(); }

function updateHud() {
  $('hudLevel').textContent = `${state.levelIdx + 1}/${LEVELS.length}`;
  $('hudLevelPts').textContent = state.levelPts;
  $('hudTotal').textContent = state.total;
  $('hudSteps').textContent = `${state.steps} / ${2 * L.M}`;
}

function draw(t) {
  const S = canvas.width / Math.max(L.w, L.h);
  ctx.fillStyle = '#0b0b10'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
    const px = x * S, py = y * S;
    if (L.walls[y][x]) {
      ctx.fillStyle = '#0f0f14'; ctx.fillRect(px, py, S, S);
      ctx.fillStyle = '#2a2a38'; ctx.fillRect(px + 2, py + 2, S - 4, S - 4);
      ctx.fillStyle = '#3a3a4c'; ctx.fillRect(px + 2, py + 2, S - 4, 4); ctx.fillRect(px + 2, py + 2, 4, S - 4);
      ctx.fillStyle = '#0f0f14'; ctx.fillRect(px + 2, py + S - 6, S - 4, 4); ctx.fillRect(px + S - 6, py + 2, 4, S - 4);
      ctx.fillStyle = '#20202b'; ctx.fillRect(px + S / 2 - 1, py + 6, 2, S / 2 - 6); ctx.fillRect(px + 6, py + S / 2, S - 12, 2);
    } else {
      ctx.fillStyle = (x + y) % 2 ? '#181820' : '#22222e'; ctx.fillRect(px, py, S, S);
      ctx.strokeStyle = '#2d2d3d'; ctx.lineWidth = 1; ctx.strokeRect(px + .5, py + .5, S - 1, S - 1);
    }
  }
  // Inicio
  ctx.save(); ctx.shadowColor = '#00a8ff'; ctx.shadowBlur = 14; ctx.strokeStyle = '#00a8ff'; ctx.lineWidth = 3;
  ctx.strokeRect(L.start.x * S + 6, L.start.y * S + 6, S - 12, S - 12); ctx.restore();
  // Portal meta
  const pulse = (Math.sin(t / 250) + 1) / 2;
  const gx = L.goal.x * S + S / 2, gy = L.goal.y * S + S / 2;
  ctx.save(); ctx.shadowColor = pulse > .5 ? '#ffcc00' : '#00ffcc'; ctx.shadowBlur = 10 + pulse * 20;
  const grad = ctx.createRadialGradient(gx, gy, 2, gx, gy, S * .42);
  grad.addColorStop(0, '#ffcc00'); grad.addColorStop(.6, '#00ffcc'); grad.addColorStop(1, '#00ffcc00');
  ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(gx, gy, S * (.32 + pulse * .08), 0, Math.PI * 2); ctx.fill(); ctx.restore();
  drawSlimeBot(S, t);
  requestAnimationFrame(draw);
}

// ---------------- Mascota ByteSlime ----------------
// Spritesheet 3 columnas x 4 filas: fila 0 abajo, 1 arriba, 2 izquierda, 3 derecha.
// Nuestro bot.d: 0=N 1=E 2=S 3=O
const SPRITE_ROWS = { 0: 1, 1: 3, 2: 0, 3: 2 };
const mascotImg = new Image();
let mascotReady = false;
mascotImg.onload = () => { mascotReady = true; };
mascotImg.src = 'mascota_spritesheet_x4.png';

const anim = { rx: null, ry: null, last: 0, fx: null }; // fx = { type: 'hit'|'win', start, dur }
function triggerFx(type, dur) { anim.fx = { type, start: performance.now(), dur }; }

function drawSlimeBot(S, t) {
  const b = state.bot;
  const dt = Math.min(0.1, (t - (anim.last || t)) / 1000); anim.last = t;
  if (anim.rx === null || Math.abs(anim.rx - b.x) > 1.5 || Math.abs(anim.ry - b.y) > 1.5) { anim.rx = b.x; anim.ry = b.y; }
  const k = Math.min(1, dt * 14);
  anim.rx += (b.x - anim.rx) * k; anim.ry += (b.y - anim.ry) * k;
  const moving = Math.abs(b.x - anim.rx) + Math.abs(b.y - anim.ry) > 0.02;

  let frame = Math.floor(t / (moving ? 110 : 220)) % 3;
  let ox = 0, oy = 0, scaleY = 1, scaleX = 1, aura = null, tint = null;
  const fx = anim.fx && t - anim.fx.start < anim.fx.dur ? anim.fx : null;
  if (fx?.type === 'hit') {
    const p = (t - fx.start) / fx.dur;
    frame = 2; scaleY = .7; scaleX = 1.2;
    const bump = Math.sin(Math.min(1, p * 3) * Math.PI) * .25;
    ox = DX[b.d] * bump; oy = DY[b.d] * bump;
    tint = `rgba(255,40,70,${.6 * (1 - p) + .15})`;
  } else if (fx?.type === 'win') {
    oy = -Math.abs(Math.sin((t - fx.start) / 110)) * .35;
    frame = Math.floor(t / 70) % 3;
    aura = true;
  }

  const cx = (anim.rx + ox) * S + S / 2, cy = (anim.ry + oy) * S + S / 2;
  ctx.save();
  if (aura) {
    const g = ctx.createRadialGradient(cx, cy, S * .1, cx, cy, S * .8);
    g.addColorStop(0, '#ffcc0088'); g.addColorStop(.5, '#00ffcc44'); g.addColorStop(1, '#00ffcc00');
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, S * .8, 0, Math.PI * 2); ctx.fill();
  }
  ctx.translate(cx, cy + S * .5 * (1 - scaleY) * .5);
  ctx.scale(scaleX, scaleY);
  ctx.shadowColor = tint ? '#ff2846' : '#00ffcc'; ctx.shadowBlur = tint ? 18 : 10;
  if (mascotReady) {
    const sw = mascotImg.width / 3, sh = mascotImg.height / 4;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mascotImg, frame * sw, SPRITE_ROWS[b.d] * sh, sw, sh, -S / 2, -S / 2, S, S);
  } else {
    drawProceduralSlime(S, frame, b.d);
  }
  if (tint) {
    ctx.globalCompositeOperation = 'source-atop';
    ctx.fillStyle = tint; ctx.fillRect(-S / 2, -S / 2, S, S);
  }
  ctx.restore();
}

// Slime pixel-art de respaldo (si no existe el spritesheet)
function drawProceduralSlime(S, frame, d) {
  const p = Math.max(2, Math.floor(S / 16)); // tamaño de "pixel"
  const squish = [0, 1, 2][frame];
  const w = 12 + squish, h = 10 - squish;    // en pixels
  const x0 = -Math.floor(w / 2) * p, y0 = (5 - h) * p + p * 2;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const inset = y === 0 ? 3 : y === 1 ? 1 : 0;
    rows.push([inset, w - inset]);
  }
  // contorno
  ctx.fillStyle = '#103020';
  rows.forEach(([a, z], y) => ctx.fillRect(x0 + (a - 1) * p, y0 + (y - 1) * p, (z - a + 2) * p, p * 3));
  // cuerpo
  rows.forEach(([a, z], y) => {
    ctx.fillStyle = y < h * .45 ? '#00ffcc' : '#20d090';
    ctx.fillRect(x0 + a * p, y0 + y * p, (z - a) * p, p);
  });
  // brillo especular
  ctx.fillStyle = '#e8fff8'; ctx.fillRect(x0 + 3 * p, y0 + 1 * p, p * 2, p); ctx.fillRect(x0 + 2 * p, y0 + 2 * p, p, p);
  // ojos según dirección
  const look = { 0: [0, -1], 1: [1, 0], 2: [0, 1], 3: [-1, 0] }[d];
  if (d === 0) return; // de espaldas: sin ojos
  const ey = y0 + Math.floor(h / 2) * p + look[1] * p;
  const ex = Math.floor(look[0] * 2) * p;
  ctx.fillStyle = '#103020';
  ctx.fillRect(ex - 3 * p, ey, p * 2, p * 2); ctx.fillRect(ex + 1 * p, ey, p * 2, p * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(ex - 3 * p, ey, p, p); ctx.fillRect(ex + 1 * p, ey, p, p);
}

// ---------------- Editor de bloques ----------------
const LABEL = { forward: '▲ Avanzar 1 Casilla', right: '↻ Girar a la Derecha', left: '↺ Girar a la Izquierda', repeat: '⟳ Repetir', while: '∞ Mientras (No en Meta)', if: '? Si' };
const KIND = { forward: 'action', right: 'action', left: 'action', repeat: 'control', while: 'control', if: 'sensor' };

function makeNode(type) {
  const n = { id: nextId++, type };
  if (type === 'repeat') { n.n = 3; n.body = []; }
  if (type === 'while') n.body = [];
  if (type === 'if') { n.cond = 'wallAhead'; n.body = []; n.else = []; }
  return n;
}
function findList(key, list = state.program) {
  if (key === 'root') return state.program;
  for (const n of list) {
    if (`${n.id}:body` === key) return n.body;
    if (`${n.id}:else` === key) return n.else;
    for (const k of ['body', 'else']) if (n[k]) { const r = findList(key, n[k]); if (r) return r; }
  }
  return null;
}
function removeNode(id, list = state.program) {
  const i = list.findIndex(n => n.id === id);
  if (i >= 0) return list.splice(i, 1)[0];
  for (const n of list) for (const k of ['body', 'else']) if (n[k]) { const r = removeNode(id, n[k]); if (r) return r; }
  return null;
}
function containsList(node, key) {
  if (`${node.id}:body` === key || `${node.id}:else` === key) return true;
  return ['body', 'else'].some(k => node[k]?.some(c => containsList(c, key)));
}

function renderProgram() {
  const root = $('program');
  root.innerHTML = '';
  renderList(state.program, root);
  if (!state.program.length) root.innerHTML = '<div class="empty">Arrastra bloques aquí</div>';
}
function renderList(list, el) {
  for (const n of list) {
    const b = document.createElement('div');
    b.className = `block ${KIND[n.type]}`; b.draggable = true; b.dataset.id = n.id;
    let html = `<span>${LABEL[n.type]}</span>`;
    if (n.type === 'repeat') html += ` <input type="number" min="1" max="10" value="${n.n}"> veces`;
    if (n.type === 'if') html += ` <select>
      <option value="wallAhead">Pared Enfrente</option><option value="wallRight">Pared a la Derecha</option>
      <option value="wallLeft">Pared a la Izquierda</option><option value="freeAhead">Libre Enfrente</option></select>`;
    html += `<button class="del" title="Eliminar">✕</button>`;
    b.innerHTML = html;
    b.querySelector('.del').onclick = (e) => { e.stopPropagation(); removeNode(n.id); renderProgram(); };
    const inp = b.querySelector('input'); if (inp) inp.onchange = () => { n.n = Math.max(1, Math.min(10, +inp.value || 1)); inp.value = n.n; };
    const sel = b.querySelector('select'); if (sel) { sel.value = n.cond; sel.onchange = () => n.cond = sel.value; }
    b.addEventListener('dragstart', (e) => { e.stopPropagation(); e.dataTransfer.setData('text/plain', 'move:' + n.id); });
    if (n.body) {
      if (n.type === 'if') b.insertAdjacentHTML('beforeend', '<div class="inner-label">entonces:</div>');
      b.appendChild(makeZone(n.body, `${n.id}:body`));
    }
    if (n.else) {
      b.insertAdjacentHTML('beforeend', '<div class="inner-label">sino:</div>');
      b.appendChild(makeZone(n.else, `${n.id}:else`));
    }
    el.appendChild(b);
  }
}
function makeZone(list, key) {
  const z = document.createElement('div');
  z.className = 'inner dropzone'; z.dataset.list = key;
  renderList(list, z);
  bindZone(z);
  return z;
}
function bindZone(z) {
  z.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); z.classList.add('over'); });
  z.addEventListener('dragleave', (e) => { e.stopPropagation(); z.classList.remove('over'); });
  z.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); z.classList.remove('over');
    if (state.running) return;
    const data = e.dataTransfer.getData('text/plain');
    const key = z.dataset.list;
    // índice de inserción según posición Y
    const kids = [...z.children].filter(c => c.classList.contains('block'));
    let idx = kids.findIndex(c => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    let node;
    if (data.startsWith('new:')) node = makeNode(data.slice(4));
    else if (data.startsWith('move:')) {
      const id = +data.slice(5);
      const target = findList(key);
      const probe = (function find(list) { for (const n of list) { if (n.id === id) return n; for (const k of ['body', 'else']) if (n[k]) { const r = find(n[k]); if (r) return r; } } })(state.program);
      if (!probe || containsList(probe, key)) return;
      const curIdx = target.indexOf(probe);
      if (curIdx >= 0 && idx > curIdx) idx--;
      node = removeNode(id);
    } else return;
    const list = findList(key);
    if (idx < 0 || idx > list.length) idx = list.length;
    list.splice(idx, 0, node);
    renderProgram();
  });
}
bindZone($('program'));
document.querySelectorAll('#toolbox .block').forEach(b => {
  b.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'new:' + b.dataset.type));
  b.addEventListener('click', () => { if (!state.running) { state.program.push(makeNode(b.dataset.type)); renderProgram(); } });
});

// ---------------- Intérprete ----------------
class Fail extends Error { constructor(msg) { super(msg); this.fail = true; } }
class Win extends Error {}

const isWall = (x, y) => x < 0 || y < 0 || x >= L.w || y >= L.h || L.walls[y][x];
const atGoal = () => state.bot.x === L.goal.x && state.bot.y === L.goal.y;
function sense(cond) {
  const { x, y, d } = state.bot;
  const look = (dd) => isWall(x + DX[dd], y + DY[dd]);
  if (cond === 'wallAhead') return look(d);
  if (cond === 'wallRight') return look((d + 1) % 4);
  if (cond === 'wallLeft') return look((d + 3) % 4);
  if (cond === 'freeAhead') return !look(d);
}

let loopGuard = 0;
async function act(type, node) {
  if (state.abort) throw new Error('abort');
  if (state.steps + 1 > 2 * L.M) throw new Fail(`Presupuesto agotado: más de ${2 * L.M} acciones.`);
  state.steps++;
  highlight(node.id);
  const b = state.bot;
  if (type === 'right') b.d = (b.d + 1) % 4;
  if (type === 'left') b.d = (b.d + 3) % 4;
  if (type === 'forward') {
    const nx = b.x + DX[b.d], ny = b.y + DY[b.d];
    if (isWall(nx, ny)) {
      state.levelPts -= 5; updateHud();
      triggerFx('hit', 900); await sleep(850);
      throw new Fail('¡Colisión contra una pared! (-5 pts)');
    }
    b.x = nx; b.y = ny;
  }
  updateHud();
  await sleep(+$('speed').max + +$('speed').min - +$('speed').value);
  if (atGoal()) throw new Win();
}
async function exec(list) {
  for (const n of list) {
    if (++loopGuard > 5000) throw new Fail('Bucle infinito detectado.');
    if (KIND[n.type] === 'action') await act(n.type, n);
    else if (n.type === 'repeat') { for (let i = 0; i < n.n; i++) await exec(n.body); }
    else if (n.type === 'while') {
      highlight(n.id);
      while (!atGoal()) {
        if (++loopGuard > 5000) throw new Fail('Bucle infinito detectado.');
        await exec(n.body);
      }
    }
    else if (n.type === 'if') { highlight(n.id); await exec(sense(n.cond) ? n.body : n.else); }
  }
}
function highlight(id) {
  document.querySelectorAll('#program .block.active').forEach(e => e.classList.remove('active'));
  if (id) document.querySelector(`#program .block[data-id="${id}"]`)?.classList.add('active');
}

async function run() {
  if (state.running || !state.program.length) return;
  resetBot();
  state.running = true; state.abort = false; loopGuard = 0;
  $('runBtn').disabled = true; $('runBtn').textContent = '▶ Executing...';
  syncSession(true);
  try {
    await exec(state.program);
    log('El programa terminó sin llegar a la meta. Ajusta y vuelve a intentarlo.');
    resetBot();
  } catch (e) {
    if (e instanceof Win) await levelComplete();
    else if (e.fail) await gameOver(e.message);
    else resetBot();
  } finally {
    state.running = false; highlight(null);
    $('runBtn').disabled = false; $('runBtn').textContent = '▶ Run';
  }
}

async function levelComplete() {
  const earned = (state.levelIdx + 1) * 100 + (2 * L.M - state.steps) * 10;
  state.total += earned;
  triggerFx('win', 1300); await sleep(1200);
  log(`Nivel ${state.levelIdx + 1} completado en ${state.steps} pasos (óptimo ${L.M}). +${earned} pts`, 'good');
  if (state.levelIdx === LEVELS.length - 1) {
    await submitRun(LEVELS.length);
    await showResult('🏆 ¡RUN COMPLETADA!', `Superaste los 10 niveles con ${state.total} puntos. Registrado en el leaderboard.`);
    state.total = 0; loadLevel(0);
  } else {
    await showResult('✔ Nivel superado', `+${earned} pts (base ${(state.levelIdx + 1) * 100} + eficiencia ${(2 * L.M - state.steps) * 10}). Total: ${state.total}`);
    loadLevel(state.levelIdx + 1);
  }
  syncSession(true);
}

async function gameOver(reason) {
  log('GAME OVER — ' + reason, 'bad');
  updateHud();
  await syncSession(true);
  await submitRun(state.levelIdx + 1);
  await showResult('☠ GAME OVER', `${reason}<br>Run terminada en el nivel ${state.levelIdx + 1} con ${state.total} pts. Permadeath: vuelves al nivel 1.`);
  state.total = 0; loadLevel(0);
  syncSession(true);
}

function showResult(title, html) {
  return new Promise(res => {
    $('resultTitle').textContent = title; $('resultText').innerHTML = html;
    $('resultModal').classList.remove('hidden');
    $('resultBtn').onclick = () => { $('resultModal').classList.add('hidden'); res(); };
  });
}
function log(msg, cls = '') {
  const d = document.createElement('div'); d.className = cls; d.textContent = '› ' + msg;
  $('log').prepend(d);
}

$('runBtn').onclick = run;
$('resetBtn').onclick = () => { state.abort = true; if (!state.running) resetBot(); };
$('clearBtn').onclick = () => { if (!state.running) { state.program = []; renderProgram(); } };
window.addEventListener('beforeunload', () => { if (state.user) syncSession(false); });

// ---------------- Asistente IA (Edge Function generate-blocks) ----------------
const AI_TYPE = { move_forward: 'forward', turn_right: 'right', turn_left: 'left', repeat: 'repeat', while_not_goal: 'while', if_wall: 'if' };
const AI_SENSOR = { wall_ahead: 'wallAhead', wall_right: 'wallRight', wall_left: 'wallLeft', free_ahead: 'freeAhead' };

function aiToNodes(blocks, depth = 0) {
  if (!Array.isArray(blocks) || depth > 4) return [];
  const out = [];
  for (const b of blocks) {
    const type = AI_TYPE[b?.type];
    if (!type) continue;
    const n = makeNode(type);
    if (type === 'repeat') { n.n = Math.max(1, Math.min(10, parseInt(b.count) || 1)); n.body = aiToNodes(b.body, depth + 1); }
    if (type === 'while') n.body = aiToNodes(b.body, depth + 1);
    if (type === 'if') { n.cond = AI_SENSOR[b.sensor] || 'wallAhead'; n.body = aiToNodes(b.then, depth + 1); n.else = aiToNodes(b.else, depth + 1); }
    out.push(n);
  }
  return out;
}

async function generateBlocksWithAI() {
  const prompt = $('ai-input').value.trim();
  if (!prompt || state.running) return;
  const btn = $('btn-generate-ai'), msg = $('ai-msg');
  btn.disabled = true; btn.textContent = '⏳ Generando...'; msg.className = 'ai-msg'; msg.textContent = '';
  try {
    const { data, error } = await sb.functions.invoke('generate-blocks', {
      body: {
        userPrompt: prompt,
        levelInfo: { id: state.levelIdx + 1, name: L.name, grid: L.grid, dir: L.dir, M: L.M },
      },
    });
    if (error) {
      let detail = error.message;
      try { detail = (await error.context.json()).error || detail; } catch {}
      throw new Error(detail);
    }
    const nodes = aiToNodes(data?.blocks);
    if (!nodes.length) throw new Error('La IA no devolvió bloques válidos.');
    state.program = nodes;
    renderProgram();
    msg.textContent = '🤖 ' + (data.explanation || 'Bloques generados.');
    log('Programa generado por IA. Revísalo antes de pulsar Run.', 'good');
  } catch (e) {
    msg.className = 'ai-msg bad';
    msg.textContent = 'Error IA: ' + e.message;
  } finally {
    btn.disabled = false; btn.textContent = '✨ Generar Bloques';
  }
}
$('btn-generate-ai').onclick = generateBlocksWithAI;
$('ai-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); generateBlocksWithAI(); } });

// ---------------- Tour ----------------
const TOUR = [
  { el: () => canvas, title: '1/3 · ByteSlime y el mapa', text: 'Este es ByteSlime, tu slime programable. Parte del recuadro azul y debe llegar al portal dorado. ¡Tocar una pared es GAME OVER!' },
  { el: () => $('tourBlocks'), title: '2/3 · Programa o pregunta a la IA', text: 'Arrastra "Avanzar 1 Casilla" al área Programa, o describe la estrategia en el Asistente IA y Claude generará los bloques. Menos pasos = más puntos.' },
  { el: () => $('runBtn'), title: '3/3 · Run & Realtime', text: 'Pulsa ▶ Run. Tu progreso se sincroniza en vivo con Supabase y compites en el leaderboard con otros jugadores.' },
];
let tourStep = 0, tourEl = null;
function startTour() { tourStep = 0; $('tour').classList.remove('hidden'); showTourStep(); }
function showTourStep() {
  tourEl?.classList.remove('tour-highlight');
  if (tourStep >= TOUR.length) { $('tour').classList.add('hidden'); localStorage.setItem('atg_tour_done', '1'); return; }
  const s = TOUR[tourStep];
  tourEl = s.el(); tourEl.classList.add('tour-highlight');
  $('tourTitle').textContent = s.title; $('tourText').textContent = s.text;
  $('tourNext').textContent = tourStep === TOUR.length - 1 ? '¡A jugar!' : 'Siguiente';
}
$('tourNext').onclick = () => { tourStep++; showTourStep(); };
$('tourSkip').onclick = () => { tourStep = TOUR.length; showTourStep(); };
$('tourBtn').onclick = startTour;

// ---------------- Init ----------------
loadLevel(0);
renderProgram();
requestAnimationFrame(draw);
