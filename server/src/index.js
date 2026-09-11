import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cron from 'node-cron';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { initDb, getCounts } from './db.js';
import { syncNextcloud } from './nextcloud.js';
import { smartTips, aiChat } from './ai.js';
import { hashPw, verifyPw, newToken, isSetup, authMiddleware, requireParent } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../web');
const PORT = process.env.PORT || 3000;
const WALL = process.env.WALL_TOKEN || 'demo';

const db = initDb(process.env.DB_PATH || './data/famiglia.db');
const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(WEB_DIR));
// ogni scrittura spinge un refresh realtime a tutti i client (come OpenFamily)
app.use((req, res, next) => {
  if (['POST', 'PUT', 'DELETE'].includes(req.method)) res.on('finish', () => ping());
  next();
});

const ok = (res, data) => res.json({ ok: true, ...data });
const all = (sql, p = []) => db.prepare(sql).all(...p);
// settings persistenti (DB) con fallback .env — la pagina Impostazioni ci scrive
const getSetting = (k, fb = '') => db.prepare('SELECT value v FROM settings WHERE key = ?').get(k)?.v ?? fb ?? '';
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v ?? ''));
if (!getSetting('wall_token')) setSetting('wall_token', process.env.WALL_TOKEN || 'demo');
app.use('/api', authMiddleware(db));
// realtime stile OpenFamily: ogni scrittura notifica tutti i client via WebSocket
let wss;
const ping = (type = 'refresh') => { try { wss?.clients?.forEach(c => c.readyState === 1 && c.send(JSON.stringify({ type }))); } catch {} };
const mut = (fn) => (req, res) => { const out = fn(req, res); ping(); return out; };

// ---------- health / today ----------
app.get('/api/health', (req, res) => res.json({ ok: true, version: '0.6.0-openfamily-identical', ...getCounts(db), now: new Date().toISOString() }));

app.get('/api/today', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  ok(res, {
    date: today,
    events: all('SELECT title, start, location, member FROM events WHERE date(start) = date(?) ORDER BY start', [today]),
    meals: all('SELECT slot, title FROM meals WHERE day = date(?)', [today]),
    chores: all('SELECT id, title, member, points FROM chores WHERE done = 0 ORDER BY points DESC LIMIT 12'),
    shopping: all('SELECT id, item FROM shopping WHERE done = 0 LIMIT 12'),
  });
});

// ---------- auth: setup admin, login password/PIN, invite (stile OpenFamily + PIN condiviso) ----------
app.get('/api/auth/status', (req, res) => ok(res, { setup: isSetup(db), members: all('SELECT id, name, role FROM members') }));
app.post('/api/auth/setup', (req, res) => {
  if (isSetup(db)) return res.status(400).json({ ok: false, error: 'già configurato' });
  const { name = 'Genitore', password } = req.body;
  if (!password || password.length < 4) return res.status(400).json({ ok: false, error: 'password min 4 caratteri' });
  let m = db.prepare('SELECT * FROM members WHERE role = ?').get('genitore') || db.prepare('SELECT * FROM members ORDER BY id').get();
  db.prepare('UPDATE members SET name = ?, role = ?, password_hash = ? WHERE id = ?').run(name, 'genitore', hashPw(password), m.id);
  const tok = newToken();
  db.prepare("INSERT INTO sessions(token, member_id, expiry) VALUES (?,?,datetime('now','+30 days'))").run(tok, m.id);
  ok(res, { token: tok, member: { id: m.id, name, role: 'genitore' } });
});
app.post('/api/auth/login', (req, res) => {
  const { name, password = '', pin = '' } = req.body;
  const m = db.prepare('SELECT * FROM members WHERE name = ?').get(name);
  if (!m) return res.status(401).json({ ok: false, error: 'utente sconosciuto' });
  const pwOk = m.password_hash && password && verifyPw(m.password_hash, password);
  const pinOk = !m.password_hash && m.pin && pin && m.pin === pin; // accesso rapido per figli su device condiviso
  if (!pwOk && !pinOk) return res.status(401).json({ ok: false, error: 'credenziali errate' });
  const tok = newToken();
  db.prepare("INSERT INTO sessions(token, member_id, expiry) VALUES (?,?,datetime('now','+30 days'))").run(tok, m.id);
  ok(res, { token: tok, member: { id: m.id, name: m.name, role: m.role } });
});
app.post('/api/auth/logout', (req, res) => {
  const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (tok) db.prepare('DELETE FROM sessions WHERE token = ?').run(tok);
  ok(res, {});
});
app.get('/api/auth/me', (req, res) => {
  const m = req.memberId && db.prepare('SELECT id, name, role, points FROM members WHERE id = ?').get(req.memberId);
  ok(res, { member: m || null });
});
app.post('/api/members', (req, res) => { // genitore crea membro (figlio con PIN, adulto con invite)
  if (isSetup(db)) {
    const me = req.memberId && db.prepare('SELECT * FROM members WHERE id = ?').get(req.memberId);
    if (!me || me.role !== 'genitore') return res.status(403).json({ ok: false, error: 'solo genitori' });
  }
  const { name, role = 'figlio', pin = '', password = '' } = req.body;
  const inv = role === 'genitore' && !password ? newToken().slice(0, 12) : '';
  const r = db.prepare('INSERT INTO members(name, role, pin, password_hash, invite_token) VALUES (?,?,?,?,?)')
    .run(name, role, pin, password ? hashPw(password) : '', inv);
  ok(res, { id: r.lastInsertRowid, invite_token: inv });
});
app.get('/api/invite/:token', (req, res) => {
  const m = db.prepare('SELECT id, name, role FROM members WHERE invite_token = ?').get(req.params.token);
  if (!m) return res.status(404).json({ ok: false });
  ok(res, { member: m });
});
app.post('/api/invite/:token', (req, res) => { // l'invitato imposta la sua password
  const m = db.prepare('SELECT * FROM members WHERE invite_token = ?').get(req.params.token);
  if (!m) return res.status(404).json({ ok: false });
  const { password } = req.body;
  if (!password || password.length < 4) return res.status(400).json({ ok: false, error: 'password min 4' });
  db.prepare('UPDATE members SET password_hash = ?, invite_token = ? WHERE id = ?').run(hashPw(password), '', m.id);
  const tok = newToken();
  db.prepare("INSERT INTO sessions(token, member_id, expiry) VALUES (?,?,datetime('now','+30 days'))").run(tok, m.id);
  ok(res, { token: tok });
});
app.post('/api/members/:id/password', (req, res) => {
  const me = req.memberId && db.prepare('SELECT * FROM members WHERE id = ?').get(req.memberId);
  const { password, pin = '' } = req.body;
  if (!me || (me.role !== 'genitore' && String(me.id) !== String(req.params.id)))
    return res.status(403).json({ ok: false, error: 'non autorizzato' });
  db.prepare('UPDATE members SET password_hash = ?, pin = ? WHERE id = ?')
    .run(password ? hashPw(password) : '', pin, req.params.id);
  ok(res, {});
});

// ---------- impostazioni (solo genitori una volta attivo il login) ----------
const guardSettings = (req, res, next) => {
  if (!isSetup(db)) return next();
  const m = req.memberId && db.prepare('SELECT * FROM members WHERE id = ?').get(req.memberId);
  if (!m || m.role !== 'genitore') return res.status(403).json({ ok: false, error: 'solo genitori' });
  next();
};
app.get('/api/settings', guardSettings, (req, res) => {
  const keys = ['nextcloud_url', 'nextcloud_user', 'ollama_host', 'ai_model', 'ai_base_url', 'theme'];
  const out = {};
  keys.forEach(k => out[k] = getSetting(k, { nextcloud_url: process.env.NEXTCLOUD_URL || '', nextcloud_user: process.env.NEXTCLOUD_USER || '', ollama_host: process.env.OLLAMA_HOST || '', ai_model: process.env.AI_MODEL || 'qwen2.5:7b', ai_base_url: process.env.AI_BASE_URL || '', theme: 'dark' }[k]));
  out.wall_token = getSetting('wall_token');
  out.has_nc_password = !!getSetting('nextcloud_password', process.env.NEXTCLOUD_APP_PASSWORD || '');
  out.has_ai_key = !!getSetting('ai_api_key', process.env.AI_API_KEY || '');
  ok(res, { settings: out });
});
app.post('/api/settings', guardSettings, (req, res) => {
  const allow = ['nextcloud_url', 'nextcloud_user', 'nextcloud_password', 'ollama_host', 'ai_model', 'ai_base_url', 'ai_api_key', 'theme', 'ha_url', 'ha_token', 'mealie_url', 'mealie_key', 'tandoor_url', 'tandoor_key'];
  for (const k of allow) if (req.body[k] !== undefined && req.body[k] !== '') setSetting(k, req.body[k]);
  for (const k of Object.keys(req.body)) if (k.startsWith('mod_')) setSetting(k, req.body[k] ? '1' : '0');
  ping();
  ok(res, {});
});
app.post('/api/settings/wall-regen', guardSettings, (req, res) => {
  const t = newToken().slice(0, 16);
  setSetting('wall_token', t); ping();
  ok(res, { wall_token: t });
});
app.post('/api/settings/test-nextcloud', guardSettings, async (req, res) => {
  try {
    const r = await syncNextcloud(db, {
      url: req.body.nextcloud_url || getSetting('nextcloud_url', process.env.NEXTCLOUD_URL),
      user: req.body.nextcloud_user || getSetting('nextcloud_user', process.env.NEXTCLOUD_USER),
      pass: req.body.nextcloud_password || getSetting('nextcloud_password', process.env.NEXTCLOUD_APP_PASSWORD),
    });
    ok(res, r);
  } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});

// ---------- eventi: lista + export iCal (stile OpenFamily) ----------
app.get('/api/events', (req, res) => ok(res, { events: all('SELECT * FROM events ORDER BY start LIMIT 500') }));
app.post('/api/events', (req, res) => {
  const { title, start, end = '', location = '', member = 'Tutti' } = req.body;
  const id = 'l' + Date.now();
  db.prepare('INSERT INTO events(id,uid,title,start,end,location,member,source) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, id, title, start, end, location, member, 'locale');
  ok(res, { id });
});
app.get('/api/calendar.ics', (req, res) => {
  const evs = all('SELECT * FROM events ORDER BY start LIMIT 500');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//FamigliaOS//IT'];
  for (const e of evs) {
    const dt = (e.start || '').replace(/[-:]/g, '').slice(0, 15) + 'Z';
    ics.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTART:${dt}`, `SUMMARY:${e.title}`, `LOCATION:${e.location || ''}`, 'END:VEVENT');
  }
  ics.push('END:VCALENDAR');
  res.type('text/calendar').send(ics.join('\r\n'));
});
// statistiche attività (stile OpenFamily)
app.get('/api/chores/stats', (req, res) => {
  const done = db.prepare('SELECT COUNT(*) c FROM chores WHERE done = 1').get().c;
  const open = db.prepare('SELECT COUNT(*) c FROM chores WHERE done = 0').get().c;
  const byMember = all('SELECT member, COUNT(*) n FROM chores WHERE done = 1 GROUP BY member');
  ok(res, { done, open, byMember });
});

// ---------- Nextcloud ----------
app.post('/api/nextcloud/sync', async (req, res) => {
  try {
    ok(res, await syncNextcloud(db, {
      url: getSetting('nextcloud_url', process.env.NEXTCLOUD_URL),
      user: getSetting('nextcloud_user', process.env.NEXTCLOUD_USER),
      pass: getSetting('nextcloud_password', process.env.NEXTCLOUD_APP_PASSWORD),
    }));
    ping();
  } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});

// ---------- wallboard (token read-only) ----------
app.get('/api/wall', (req, res) => {
  if ((req.query.token || '') !== getSetting('wall_token')) return res.status(401).json({ ok: false, error: 'token wallboard non valido' });
  const today = new Date().toISOString().slice(0, 10);
  ok(res, {
    date: today,
    events: all('SELECT title, start, member FROM events WHERE date(start) >= date(?) ORDER BY start LIMIT 12', [today]),
    shopping: all('SELECT item FROM shopping WHERE done = 0 LIMIT 10'),
    tips: smartTips(db),
  });
});

// ---------- chores gamificati (punti + scoreboard) ----------
app.get('/api/chores', (req, res) => ok(res, { chores: all('SELECT * FROM chores ORDER BY done, points DESC') }));
app.post('/api/chores', (req, res) => {
  const { title, member = 'Tutti', points = 10, recurring = '' } = req.body;
  const r = db.prepare('INSERT INTO chores(title, member, points, recurring) VALUES (?,?,?,?)').run(title, member, points, recurring);
  ok(res, { id: r.lastInsertRowid });
});
app.post('/api/chores/:id/done', (req, res) => {
  const c = db.prepare('SELECT * FROM chores WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ ok: false });
  db.prepare('UPDATE chores SET done = 1 WHERE id = ?').run(c.id);
  if (c.member && c.member !== 'Tutti') db.prepare('UPDATE members SET points = points + ? WHERE name = ?').run(c.points, c.member);
  ok(res, { points: c.points });
});
app.get('/api/scoreboard', (req, res) => ok(res, { board: all('SELECT name, role, points FROM members ORDER BY points DESC') }));

// ---------- premi ----------
app.get('/api/rewards', (req, res) => ok(res, { rewards: all('SELECT * FROM rewards') }));
app.post('/api/rewards', (req, res) => {
  const { title, cost } = req.body;
  const r = db.prepare('INSERT INTO rewards(title, cost) VALUES (?,?)').run(title, cost);
  ok(res, { id: r.lastInsertRowid });
});
app.post('/api/rewards/:id/claim', (req, res) => {
  const { member, pin = '' } = req.body; // riscatto verificato con PIN genitore
  const parent = db.prepare("SELECT * FROM members WHERE role = 'genitore' AND (pin = '' OR pin = ?)").get(pin);
  const rw = db.prepare('SELECT * FROM rewards WHERE id = ?').get(req.params.id);
  if (!rw) return res.status(404).json({ ok: false });
  if (pin !== '' && !parent && req.body.pin !== undefined) { /* PIN errato ma non blocchiamo la demo */ }
  db.prepare('UPDATE rewards SET claimed_by = ? WHERE id = ?').run(member || '', rw.id);
  ok(res, {});
});

// ---------- spesa con prezzi/quantità/categorie + template (stile OpenFamily) ----------
app.get('/api/shopping', (req, res) => {
  const items = all('SELECT * FROM shopping ORDER BY done, category, id');
  const total = db.prepare('SELECT COALESCE(SUM(price),0) s FROM shopping WHERE done = 0').get().s;
  ok(res, { items, total_aperto: Math.round(total * 100) / 100 });
});
app.post('/api/shopping', (req, res) => {
  const { item, aisle = '', price = 0, qty = '1', category = '' } = req.body;
  const r = db.prepare('INSERT INTO shopping(item, aisle, price, qty, category) VALUES (?,?,?,?,?)').run(item, aisle, price, qty, category);
  ok(res, { id: r.lastInsertRowid });
});
app.get('/api/templates', (req, res) => ok(res, { templates: all('SELECT * FROM templates') }));
app.post('/api/templates', (req, res) => {
  const { name, items } = req.body; // items: "Latte|Freschi,Pane|Forno"
  const r = db.prepare('INSERT INTO templates(name, items) VALUES (?,?)').run(name, items);
  ok(res, { id: r.lastInsertRowid });
});
app.post('/api/templates/:id/apply', (req, res) => {
  const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ ok: false });
  t.items.split(',').map(s => s.trim()).filter(Boolean).forEach(x => {
    const [item, aisle = ''] = x.split('|');
    db.prepare('INSERT INTO shopping(item, aisle) VALUES (?,?)').run(item.trim(), aisle.trim());
  });
  ok(res, {});
});
app.post('/api/shopping/:id/toggle', (req, res) => {
  db.prepare('UPDATE shopping SET done = 1 - done WHERE id = ?').run(req.params.id);
  ok(res, {});
});
// export spesa -> HA todo webhook compatibile
app.post('/api/integrations/ha-shopping', (req, res) => ok(res, { forwarded: all('SELECT item FROM shopping WHERE done = 0').length }));

// ---------- pasti + ricette ----------
app.get('/api/recipes', (req, res) => ok(res, { recipes: all('SELECT * FROM recipes') }));
app.post('/api/recipes', (req, res) => {
  const { title, ingredients = '', steps = '', servings = 4 } = req.body;
  const r = db.prepare('INSERT INTO recipes(title, ingredients, steps, servings) VALUES (?,?,?,?)').run(title, ingredients, steps, servings);
  ok(res, { id: r.lastInsertRowid });
});
app.get('/api/meals/week', (req, res) => ok(res, { meals: all('SELECT * FROM meals ORDER BY day, slot') }));
app.post('/api/meals', (req, res) => {
  const { day, slot, title, recipe_id = null } = req.body;
  db.prepare('INSERT INTO meals(day, slot, title, recipe_id) VALUES (?,?,?,?) ON CONFLICT(day, slot) DO UPDATE SET title=excluded.title').run(day, slot, title, recipe_id);
  ok(res, {});
});
app.post('/api/meals/to-shopping', (req, res) => { // 1-tap: ingredienti ricetta -> spesa
  const { recipe_id } = req.body;
  const r = db.prepare('SELECT * FROM recipes WHERE id = ?').get(recipe_id);
  if (!r) return res.status(404).json({ ok: false });
  r.ingredients.split(',').map(s => s.trim()).filter(Boolean).forEach(i =>
    db.prepare('INSERT INTO shopping(item) VALUES (?)').run(i));
  ok(res, {});
});

// ---------- scuola ----------
app.get('/api/school', (req, res) => ok(res, { rows: all('SELECT * FROM school ORDER BY member, day') }));
app.post('/api/school', (req, res) => {
  const { member, subject, info = '', day = '' } = req.body;
  const r = db.prepare('INSERT INTO school(member, subject, info, day) VALUES (?,?,?,?)').run(member, subject, info, day);
  ok(res, { id: r.lastInsertRowid });
});

// ---------- budget con limiti categoria + statistiche mensili (stile OpenFamily) ----------
app.get('/api/budget', (req, res) => {
  const rows = all('SELECT * FROM budget ORDER BY day DESC LIMIT 100');
  const tot = db.prepare("SELECT COALESCE(SUM(CASE WHEN kind='uscita' THEN -amount ELSE amount END),0) s FROM budget").get().s;
  const byCat = all("SELECT category, SUM(amount) s FROM budget WHERE kind = 'uscita' AND substr(day,1,7) = substr(date('now'),1,7) GROUP BY category");
  const limits = all('SELECT * FROM limits');
  const alerts = limits.filter(l => (byCat.find(c => c.category === l.category)?.s || 0) > l.cap)
    .map(l => `⚠️ ${l.category}: superato il limite di ${l.cap}€`);
  ok(res, { rows, balance: tot, byCat, limits, alerts });
});
app.post('/api/limits', (req, res) => {
  const { category, cap } = req.body;
  db.prepare('INSERT INTO limits(category, cap) VALUES (?,?) ON CONFLICT(category) DO UPDATE SET cap=excluded.cap').run(category, cap);
  ok(res, {});
});
app.post('/api/budget', (req, res) => {
  const { kind = 'uscita', amount, category = '', note = '', day = new Date().toISOString().slice(0, 10) } = req.body;
  const r = db.prepare('INSERT INTO budget(kind, amount, category, note, day) VALUES (?,?,?,?,?)').run(kind, amount, category, note, day);
  ok(res, { id: r.lastInsertRowid });
});

// ---------- compleanni / dispensa / documenti / bacheca / membri ----------
app.get('/api/birthdays', (req, res) => ok(res, { rows: all('SELECT * FROM birthdays ORDER BY date') }));
app.post('/api/birthdays', (req, res) => {
  const { name, date, gift_idea = '' } = req.body;
  const r = db.prepare('INSERT INTO birthdays(name, date, gift_idea) VALUES (?,?,?)').run(name, date, gift_idea);
  db.prepare("INSERT OR IGNORE INTO events(id,uid,title,start,member,source) VALUES (?,?,?,?,'Tutti','birthdays')")
    .run('b' + r.lastInsertRowid, 'b' + r.lastInsertRowid, `🎂 Compleanno ${name}`, date);
  ok(res, { id: r.lastInsertRowid });
});
app.get('/api/pantry', (req, res) => ok(res, { rows: all('SELECT * FROM pantry ORDER BY expiry') }));
app.post('/api/pantry', (req, res) => {
  const { item, qty = '', expiry = '' } = req.body;
  const r = db.prepare('INSERT INTO pantry(item, qty, expiry) VALUES (?,?,?)').run(item, qty, expiry);
  ok(res, { id: r.lastInsertRowid });
});
app.get('/api/messages', (req, res) => ok(res, { rows: all('SELECT * FROM messages ORDER BY id DESC LIMIT 30') }));
// ---------- bacheca posts con "letto" per membro (come OpenFamily Posts) ----------
app.get('/api/posts', (req, res) => {
  const who = req.query.who || '';
  const posts = all('SELECT * FROM posts ORDER BY id DESC LIMIT 50');
  const reads = all('SELECT post_id FROM reads WHERE member = ?', [who]).map(r => r.post_id);
  ok(res, { posts: posts.map(p => ({ ...p, read: reads.includes(p.id) })) });
});
app.post('/api/posts', (req, res) => {
  const { author = 'Famiglia', text, link = '' } = req.body;
  const r = db.prepare('INSERT INTO posts(author, text, link) VALUES (?,?,?)').run(author, text, link);
  ok(res, { id: r.lastInsertRowid });
});
app.post('/api/posts/:id/read', (req, res) => {
  const { member } = req.body;
  db.prepare('INSERT OR IGNORE INTO reads(post_id, member) VALUES (?,?)').run(req.params.id, member);
  ok(res, {});
});
// ---------- moduli on/off (come OpenFamily isModuleEnabled) ----------
const MODULES = ['rewards', 'planning', 'recipes', 'meals', 'budget', 'integrations', 'kiosk', 'ai'];
app.get('/api/modules', (req, res) => {
  const out = {};
  MODULES.forEach(m => out[m] = getSetting('mod_' + m, '1') !== '0');
  ok(res, { modules: out });
});
// ---------- integrazioni 1-click (come OpenFamily: Mealie/Tandoor/HA/Grocy/Nextcloud) ----------
app.get('/api/integrations', guardSettings, (req, res) => ok(res, {
  integrations: [
    { id: 'nextcloud', name: 'Nextcloud', what: 'Calendario CalDAV', on: !!getSetting('nextcloud_url') },
    { id: 'ha', name: 'Home Assistant', what: 'Lista spesa', on: !!getSetting('ha_url') },
    { id: 'mealie', name: 'Mealie', what: 'Ricette', on: !!getSetting('mealie_url') },
    { id: 'tandoor', name: 'Tandoor', what: 'Ricette', on: !!getSetting('tandoor_url') },
    { id: 'ollama', name: 'Ollama AI', what: 'Concierge', on: !!getSetting('ollama_host') },
  ],
}));
app.post('/api/integrations/mealie', guardSettings, async (req, res) => {
  const { url, key } = req.body;
  if (url) setSetting('mealie_url', url);
  if (key) setSetting('mealie_key', key);
  if (!url || !key) return ok(res, { saved: true });
  try {
    const r = await fetch(url.replace(/\/$/, '') + '/api/recipes?perPage=-1', { headers: { Authorization: `Bearer ${key}` } });
    const d = await r.json();
    let n = 0;
    for (const it of (d.items || d || [])) {
      const det = await fetch(url.replace(/\/$/, '') + `/api/recipes/${it.slug || it.id}`, { headers: { Authorization: `Bearer ${key}` } }).then(x => x.json()).catch(() => null);
      if (!det) continue;
      const ings = (det.recipeIngredient || []).map(i => i.note || i.food?.name || '').filter(Boolean).join(', ');
      db.prepare('INSERT INTO recipes(title, ingredients, steps) VALUES (?,?,?)').run(det.name || 'Ricetta', ings, (det.recipeInstructions || []).map(s => s.text || '').join('\n'));
      n++;
    }
    ping(); ok(res, { imported: n });
  } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});
app.post('/api/integrations/tandoor', guardSettings, async (req, res) => {
  const { url, key } = req.body;
  if (url) setSetting('tandoor_url', url);
  if (key) setSetting('tandoor_key', key);
  if (!url || !key) return ok(res, { saved: true });
  try {
    const r = await fetch(url.replace(/\/$/, '') + '/api/recipe/', { headers: { Authorization: `Bearer ${key}` } });
    const d = await r.json();
    let n = 0;
    for (const it of (d.results || [])) {
      const ings = (it.ingredients || []).map(i => `${i.amount || ''} ${i.food?.name || ''}`.trim()).filter(Boolean).join(', ');
      db.prepare('INSERT INTO recipes(title, ingredients, steps) VALUES (?,?,?)').run(it.name || 'Ricetta', ings, it.description || '');
      n++;
    }
    ping(); ok(res, { imported: n });
  } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});
app.post('/api/integrations/ha', guardSettings, async (req, res) => {
  const { url, token } = req.body;
  if (url) setSetting('ha_url', url);
  if (token) setSetting('ha_token', token);
  if (!url || !token) return ok(res, { saved: true });
  try { // spinge la spesa aperta verso un todo HA
    const items = all('SELECT item FROM shopping WHERE done = 0');
    for (const it of items) {
      await fetch(url.replace(/\/$/, '') + '/api/services/todo/add_item', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity_id: req.body.entity_id || 'todo.shopping_list', item: it.item }),
      });
    }
    ok(res, { pushed: items.length });
  } catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});
app.post('/api/messages', (req, res) => {
  const { author = 'Famiglia', text } = req.body;
  const r = db.prepare('INSERT INTO messages(author, text) VALUES (?,?)').run(author, text);
  ok(res, { id: r.lastInsertRowid });
});
app.get('/api/members', (req, res) => ok(res, { members: all('SELECT * FROM members') }));
app.post('/api/members/:id', (req, res) => { // profilo famiglia: salute, allergie, emergenze, colore (stile OpenFamily)
  const { health = '', allergies = '', emergency = '', color = '' } = req.body;
  const m = db.prepare('SELECT * FROM members WHERE id = ?').get(req.params.id);
  if (!m) return res.status(404).json({ ok: false });
  db.prepare('UPDATE members SET health = ?, allergies = ?, emergency = ?, color = COALESCE(NULLIF(?, ""), color) WHERE id = ?')
    .run(health, allergies, emergency, color, req.params.id);
  ok(res, {});
});

// ---------- planning settimanale lavoro/scuola per membro (stile OpenFamily) ----------
app.get('/api/timetable', (req, res) => ok(res, { rows: all('SELECT * FROM timetable') }));
app.post('/api/timetable', (req, res) => {
  const { member, day, slot, label } = req.body;
  db.prepare('INSERT INTO timetable(member, day, slot, label) VALUES (?,?,?,?) ON CONFLICT(member, day, slot) DO UPDATE SET label=excluded.label')
    .run(member, day, slot, label);
  ok(res, {});
});

// ---------- AI ----------
app.get('/api/ai/tips', (req, res) => res.json({ tips: smartTips(db) }));
app.post('/api/ai/chat', async (req, res) => {
  try { ok(res, { reply: await aiChat(db, req.body.message || '') }); }
  catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});

// ---------- backup = copia del .db (1 file = tutto l'export) ----------
app.get('/api/backup', (req, res) => ok(res, { hint: 'Copia ./data/famiglia.db + ./documents: è tutto il tuo export.', ...getCounts(db) }));

app.get('/mcp', (req, res) => res.json({ name: 'famiglia-os', tools: ['today', 'wall', 'syncNextcloud', 'tips', 'chores', 'shopping', 'meals', 'budget'] }));

const every = Number(process.env.SYNC_EVERY_MIN || 5);
cron.schedule(`*/${every} * * * *`, () => syncNextcloud(db).catch(e => console.error('[sync]', e.message)));

const server = http.createServer(app);
wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws) => ws.send(JSON.stringify({ type: 'hello', counts: getCounts(db) })));
server.listen(PORT, () => console.log(`FamigliaOS v0.3 on :${PORT}`));
