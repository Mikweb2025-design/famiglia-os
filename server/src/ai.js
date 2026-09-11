// Consigli smart spiegabili: regole deterministiche sui tuoi dati.
// v0.5: l'LLM li trasforma in frasi gentili. Mai l'LLM a decidere da solo.
export function smartTips(db) {
  const tips = [];
  try {
    const overdue = db.prepare('SELECT COUNT(*) c FROM chores WHERE done = 0').get().c;
    if (overdue >= 3) tips.push({ icon: '🧹', text: `${overdue} faccende aperte: assegna la più pesante al prossimo libero per sbloccare punti.` });
    const lista = db.prepare('SELECT COUNT(*) c FROM shopping WHERE done = 0').get().c;
    if (lista >= 5) tips.push({ icon: '🛒', text: `Lista spesa a ${lista} voci: raggruppala per corsia prima di uscire.` });
    const today = new Date().toISOString().slice(0, 10);
    const stasera = db.prepare('SELECT title FROM meals WHERE day = date(?) AND slot = ?').get(today, 'cena');
    if (!stasera) tips.push({ icon: '🍝', text: 'Cena di stasera vuota: riusa un piatto degli ultimi 7 giorni per variare senza stress.' });
    const ev = db.prepare('SELECT COUNT(*) c FROM events WHERE date(start) = date(?)').get(today).c;
    if (ev === 0) tips.push({ icon: '📅', text: 'Oggi libero da eventi Nextcloud: buco perfetto per i compiti arretrati.' });
    const scad = db.prepare("SELECT item, expiry FROM pantry WHERE expiry <> '' AND date(expiry) <= date('now','+3 days') LIMIT 3").all();
    scad.forEach(s => tips.push({ icon: '⏰', text: `${s.item} scade il ${s.expiry}: mettilo nel menu di domani.` }));
  } catch { /* tabelle non ancora migrate */ }
  if (!tips.length) tips.push({ icon: '✨', text: 'Tutto in ordine. Goditi il divano.' });
  return tips;
}

// AI concierge locale-first: prova Ollama in casa, fallback regole smart (nessuna chiave = funziona lo stesso)
export async function aiChat(db, message) {
  const m = message.toLowerCase();
  const today = new Date().toISOString().slice(0, 10);
  const gs = (k) => { try { return db.prepare('SELECT value v FROM settings WHERE key = ?').get(k)?.v; } catch { return undefined; } };
  const host = gs('ollama_host') || process.env.OLLAMA_HOST;
  const model = gs('ai_model') || process.env.AI_MODEL || 'qwen2.5:7b';
  if (host) {
    try {
      const ctx = `Oggi: ${today}. Eventi: ${JSON.stringify(db.prepare('SELECT title, start FROM events ORDER BY start LIMIT 10').all())}. Spesa: ${JSON.stringify(db.prepare('SELECT item FROM shopping WHERE done=0').all())}.`;
      const r = await fetch(`${host}/api/generate`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: `${ctx}\nDomanda famiglia: ${message}\nRispondi in italiano, breve e pratico:`, stream: false }),
      });
      if (r.ok) { const j = await r.json(); if (j.response) return j.response; }
    } catch { /* ollama spento -> fallback regole */ }
  }
  if (m.includes('cena') || m.includes('cucino') || m.includes('frigo'))
    return 'Guarda la dispensa e riusa: pasta al pomodoro + verdura in scadenza. Vuoi che aggiunga gli ingredienti mancanti alla spesa?';
  if (m.includes('settimana') || m.includes('riassumi'))
    return `Oggi ${today}: ${db.prepare('SELECT COUNT(*) c FROM events WHERE date(start)=date(?)').get(today).c} eventi, ${db.prepare('SELECT COUNT(*) c FROM chores WHERE done=0').get().c} faccende aperte, ${db.prepare('SELECT COUNT(*) c FROM shopping WHERE done=0').get().c} voci in spesa.`;
  if (m.includes('spesa')) return 'Lista pronta: dimmi cosa manca e la aggiungo. Consiglio: raggruppa per corsia.';
  return 'Sono il concierge di casa 🏡: chiedimi "cosa cucino stasera?", "riassumi la settimana" o "cosa scade in dispensa?".';
}
