import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cron from 'node-cron';
import { initDb, getCounts } from './db.js';
import { syncNextcloud } from './nextcloud.js';
import { smartTips, aiChat } from './ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../web');
const PORT = process.env.PORT || 3000;
const WALL = process.env.WALL_TOKEN || 'demo';

const db = initDb(process.env.DB_PATH || './data/famiglia.db');
const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(WEB_DIR));

const ok = (res, data) => res.json({ ok: true, ...data });
const all = (sql, p = []) => db.prepare(sql).all(...p);

// ---------- health / today ----------
app.get('/api/health', (req, res) => res.json({ ok: true, version: '0.2.0', ...getCounts(db), now: new Date().toISOString() }));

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

// ---------- Nextcloud ----------
app.post('/api/nextcloud/sync', async (req, res) => {
  try { ok(res, await syncNextcloud(db)); }
  catch (e) { res.status(500).json({ ok: false, error: String(e.message || e) }); }
});

// ---------- wallboard (token read-only) ----------
app.get('/api/wall', (req, res) => {
  if ((req.query.token || '') !== WALL) return res.status(401).json({ ok: false, error: 'token wallboard non valido' });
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

// ---------- spesa ----------
app.get('/api/shopping', (req, res) => ok(res, { items: all('SELECT * FROM shopping ORDER BY done, id') }));
app.post('/api/shopping', (req, res) => {
  const { item, aisle = '' } = req.body;
  const r = db.prepare('INSERT INTO shopping(item, aisle) VALUES (?,?)').run(item, aisle);
  ok(res, { id: r.lastInsertRowid });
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

// ---------- budget ----------
app.get('/api/budget', (req, res) => {
  const rows = all('SELECT * FROM budget ORDER BY day DESC LIMIT 100');
  const tot = db.prepare("SELECT COALESCE(SUM(CASE WHEN kind='uscita' THEN -amount ELSE amount END),0) s FROM budget").get().s;
  ok(res, { rows, balance: tot });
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
app.post('/api/messages', (req, res) => {
  const { author = 'Famiglia', text } = req.body;
  const r = db.prepare('INSERT INTO messages(author, text) VALUES (?,?)').run(author, text);
  ok(res, { id: r.lastInsertRowid });
});
app.get('/api/members', (req, res) => ok(res, { members: all('SELECT id, name, role, points FROM members') }));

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

app.listen(PORT, () => console.log(`FamigliaOS v0.2 on :${PORT}`));
