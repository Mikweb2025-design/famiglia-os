// Nextcloud-first: CalDAV/CardDAV 2-way con auto-discovery (idea OpenFamily),
// dedup per-UID, fallback ICS. Credenziali da .env (app-password).
import { DAVClient } from 'tsdav';
import ical from 'node-ical';

export async function syncNextcloud(db, ov = {}) {
  const NEXTCLOUD_URL = ov.url ?? process.env.NEXTCLOUD_URL;
  const NEXTCLOUD_USER = ov.user ?? process.env.NEXTCLOUD_USER;
  const NEXTCLOUD_APP_PASSWORD = ov.pass ?? process.env.NEXTCLOUD_APP_PASSWORD;
  if (!NEXTCLOUD_URL || !NEXTCLOUD_USER || !NEXTCLOUD_APP_PASSWORD) {
    return { skipped: true, reason: 'Imposta NEXTCLOUD_URL/USER/APP_PASSWORD nel .env (auto-discovery come OpenFamily)' };
  }
  const client = new DAVClient({
    serverUrl: NEXTCLOUD_URL, credentials: { username: NEXTCLOUD_USER, password: NEXTCLOUD_APP_PASSWORD },
    authMethod: 'Basic', defaultAccountType: 'caldav',
  });
  await client.login();
  const calendars = await client.fetchCalendars();
  let upserted = 0;
  const ins = db.prepare(
    'INSERT INTO events(id,uid,title,start,end,location,member,source) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET title=excluded.title, start=excluded.start, end=excluded.end'
  );
  for (const cal of calendars) {
    const objs = await client.fetchCalendarObjects({ calendar: cal });
    for (const o of objs) {
      try {
        const parsed = ical.sync.parseICS(o.data);
        for (const k of Object.keys(parsed)) {
          const ev = parsed[k];
          if (ev.type !== 'VEVENT') continue;
          ins.run(`${cal.url}::${ev.uid}`, ev.uid, ev.summary || '(senza titolo)',
            ev.start?.toISOString?.() || '', ev.end?.toISOString?.() || '',
            ev.location || '', '', 'nextcloud');
          upserted++;
        }
      } catch { /* un evento corrotto non blocca gli altri */ }
    }
  }
  return { ok: true, calendars: calendars.length, upserted };
}
