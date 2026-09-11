import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function initDb(p) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const db = new Database(p);
  db.exec(`
    CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, uid TEXT UNIQUE, title TEXT, start TEXT, end TEXT, location TEXT, member TEXT, source TEXT);
    CREATE TABLE IF NOT EXISTS contacts(id TEXT PRIMARY KEY, name TEXT, birthday TEXT);
    CREATE TABLE IF NOT EXISTS members(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, role TEXT DEFAULT 'figlio', pin TEXT DEFAULT '', points INTEGER DEFAULT 0, avatar TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS chores(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, member TEXT DEFAULT 'Tutti', points INTEGER DEFAULT 10, done INTEGER DEFAULT 0, recurring TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS rewards(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, cost INTEGER, claimed_by TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS shopping(id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT, aisle TEXT DEFAULT '', done INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS recipes(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, ingredients TEXT DEFAULT '', steps TEXT DEFAULT '', servings INTEGER DEFAULT 4);
    CREATE TABLE IF NOT EXISTS meals(day TEXT, slot TEXT, title TEXT, recipe_id INTEGER, PRIMARY KEY(day, slot));
    CREATE TABLE IF NOT EXISTS pantry(id INTEGER PRIMARY KEY AUTOINCREMENT, item TEXT, qty TEXT DEFAULT '', expiry TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS school(id INTEGER PRIMARY KEY AUTOINCREMENT, member TEXT, subject TEXT, info TEXT, day TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS budget(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, amount REAL, category TEXT, note TEXT DEFAULT '', day TEXT);
    CREATE TABLE IF NOT EXISTS birthdays(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, date TEXT, gift_idea TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT, text TEXT, ack INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS documents(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, tag TEXT DEFAULT '', note TEXT DEFAULT '');
  `);
  // migrazioni leggere stile OpenFamily (colonne/categorie/prezzi)
  const col = (t, c, def) => {
    const has = db.prepare(`PRAGMA table_info(${t})`).all().some(r => r.name === c);
    if (!has) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`);
  };
  col('shopping', 'price', 'REAL DEFAULT 0');
  col('shopping', 'qty', 'TEXT DEFAULT "1"');
  col('shopping', 'category', 'TEXT DEFAULT ""');
  col('chores', 'priority', 'INTEGER DEFAULT 2');
  col('chores', 'due', 'TEXT DEFAULT ""');
  col('members', 'health', 'TEXT DEFAULT ""');
  col('members', 'allergies', 'TEXT DEFAULT ""');
  col('members', 'emergency', 'TEXT DEFAULT ""');
  col('members', 'color', 'TEXT DEFAULT "#7dd3fc"');
  col('budget', 'recurring', 'TEXT DEFAULT ""');
  col('members', 'password_hash', 'TEXT DEFAULT ""');
  col('members', 'invite_token', 'TEXT DEFAULT ""');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, member_id INTEGER, expiry TEXT);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS posts(id INTEGER PRIMARY KEY AUTOINCREMENT, author TEXT, text TEXT, link TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now','localtime')));
    CREATE TABLE IF NOT EXISTS reads(post_id INTEGER, member TEXT, PRIMARY KEY(post_id, member));
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS templates(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, items TEXT);
    CREATE TABLE IF NOT EXISTS timetable(member TEXT, day TEXT, slot TEXT, label TEXT, PRIMARY KEY(member, day, slot));
    CREATE TABLE IF NOT EXISTS limits(category TEXT PRIMARY KEY, cap REAL);
  `);
  const seed = (sql, params = []) => db.prepare(sql).run(...params);
  if (!db.prepare('SELECT COUNT(*) c FROM members').get().c) {
    seed("INSERT INTO members(name,role,pin) VALUES ('Marco','genitore','1234'),('Sofia','figlio',''),('Tutti','famiglia','')");
    seed("INSERT INTO chores(title,member,points,recurring) VALUES ('Riordina cameretta','Sofia',10,'giornaliera'),('Porta fuori vetro','Marco',15,'settimanale'),('Apparecchia tavola','Tutti',5,'giornaliera')");
    seed("INSERT INTO shopping(item,aisle) VALUES ('Latte','Freschi'),('Pane','Forno'),('Pomodori','Ortofrutta')");
    seed("INSERT INTO recipes(title,ingredients,steps) VALUES ('Pasta al pomodoro','400g pasta, 500g pelati, aglio, basilico','1. Soffriggi aglio 2. Aggiungi pelati 20min 3. Cuoci pasta e unisci')");
    seed("INSERT INTO rewards(title,cost) VALUES ('Serata cinema a scelta',100),('Gelato extra',30)");
    seed("INSERT INTO birthdays(name,date,gift_idea) VALUES ('Nonna','2026-10-12','Sciarpa + disegno')");
    seed("INSERT INTO messages(author,text) VALUES ('Marco','Benvenuti in FamigliaOS! 🏡')");
    const t = new Date().toISOString();
    seed("INSERT OR IGNORE INTO events(id,uid,title,start,member,source) VALUES ('demo1','demo1','Prova generale 🛋️',?,'Tutti','demo')", [t]);
  }
  return db;
}

export function getCounts(db) {
  const q = (t) => { try { return db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c; } catch { return 0; } };
  return { events: q('events'), chores: q('chores'), shopping: q('shopping'), members: q('members'), recipes: q('recipes') };
}
