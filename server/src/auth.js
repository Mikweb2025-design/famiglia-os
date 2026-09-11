import crypto from 'node:crypto';

// Password con salt (SHA-256, niente dipendenze) + sessioni Bearer + PIN rapido per device condivisi.
export const hashPw = (pw) => {
  const salt = crypto.randomBytes(8).toString('hex');
  return `${salt}$${crypto.createHash('sha256').update(salt + pw).digest('hex')}`;
};
export const verifyPw = (stored, pw) => {
  if (!stored || !stored.includes('$')) return false;
  const [salt, h] = stored.split('$');
  return crypto.createHash('sha256').update(salt + pw).digest('hex') === h;
};
export const newToken = () => crypto.randomBytes(24).toString('hex');

export const isSetup = (db) =>
  db.prepare("SELECT COUNT(*) c FROM members WHERE password_hash <> ''").get().c > 0;

export function authMiddleware(db) {
  return (req, res, next) => {
    const full = req.baseUrl + req.path; // app.use('/api') taglia il prefisso da req.path
    const open = ['/api/health', '/api/auth/setup', '/api/auth/login', '/api/auth/status', '/api/wall'];
    if (req.method === 'GET' && (full === '/api/calendar.ics' || full === '/mcp')) return next();
    if (open.some(p => full === p || full.startsWith(p + '/'))) return next();
    if (req.method === 'GET' && full.startsWith('/api/') && !isSetup(db)) return next(); // open finché non imposti password
    const tok = (req.headers.authorization || '').replace(/^Bearer /, '');
    const s = tok && db.prepare("SELECT * FROM sessions WHERE token = ? AND datetime(expiry) > datetime('now')").get(tok);
    if (!s && req.method !== 'GET') return res.status(401).json({ ok: false, error: 'login richiesto' });
    if (!s && isSetup(db)) return res.status(401).json({ ok: false, error: 'login richiesto' });
    req.memberId = s?.member_id || null;
    next();
  };
}

export const requireParent = (db) => (req, res, next) => {
  const m = req.memberId && db.prepare('SELECT * FROM members WHERE id = ?').get(req.memberId);
  if (!m || m.role !== 'genitore') return res.status(403).json({ ok: false, error: 'solo genitori' });
  next();
};
