# FamigliaOS — il Family OS personale (sintesi di 7 repo)

[![Donate with PayPal](https://img.shields.io/badge/Donate-PayPal-0070BA?style=for-the-badge&logo=paypal&logoColor=white)](https://www.paypal.com/donate/?business=info%40daniele-michelin.com&currency_code=EUR&no_recurring=1)

If this project helps you, you can support it with a **one-time donation** via PayPal (info@daniele-michelin.com). No subscription.

> PWA moderna multipiattaforma + Wallboard da cucina + Nextcloud come verità + AI smart. Self-hosted, 1 container, 0 tracker.

## 1. Analisi delle 7 repo (cosa rubiamo a chi)

| # | Repo | Stelle | Stack | Il meglio da copiare | Cosa scartiamo |
|---|------|--------|-------|----------------------|----------------|
| 1 | **Yuvomi** `ulsklyc/yuvomi` (ex Oikos) | 1434★ | Node 22, pure ES modules no-framework, SQLite + SQLCipher AES-256, PWA mobile-first offline read-only | **Base architetturale**: 19 moduli indipendenti on/off, Liquid Glass CSS + spring animations, **CalDAV 2-way (Nextcloud/iCloud/Radicale) + CardDAV**, ICS subscriptions, wall mode + Immich screensaver, API Tokens scoped + **endpoint MCP `/mcp`** per agenti AI, Mealie/Tandoor mirror, dispensa/scadente, backup WebDAV | Zero-build puro rende le animazioni complesse più faticose → noi usiamo Vite + Motion |
| 2 | **FamilyNido** `pablitofernandez/FamilyNido` | 73★ | .NET 10 + Angular 21, vertical slices, Docker compose 10 min | **Tablet mode 6 pagine rotanti** (Home/Cole/Tasks/Calendar/Meals/Wall) con wake-lock, **chores gamificati con scoreboard**, open API per n8n/HA/Shortcuts iOS, moduli opt-in da nav | Backend .NET troppo pesante per un NAS; Google mirror solo 1-way |
| 3 | **Tribu** `itsDNNS/tribu` | 17★ | FastAPI + Next.js + Postgres + Valkey, GHCR, 24 lingue | **Shared Home Display con token read-only revocabile** (device ≠ membro, niente login personale sul tablet), **CalDAV/CardDAV bidirezionali + VTODO tasks** (iOS Reminders / DAVx5+Tasks.org), package Home Assistant, demo mode | Postgres+Valkey overkill per 1 famiglia → SQLite |
| 4 | **OpenFamily** `NexaFlowFrance/OpenFamily` | 155★ | Node + WebSocket realtime, PWA, AGPL-3 | **Nextcloud CalDAV auto-discovery + dedup per-UID** (la prova che Nextcloud-first funziona), sync shopping con Grocy/HA, ricette Mealie/Tandoor 1-click, budget con limiti/categorie, realtime WS | AGPL copyleft stretto; niente wallboard nativo |
| 5 | **FamilyHub** `gpciancio/familyHub` (2017, storico) | 3★ | React + Node + Socket.io + Google Calendar + Weather API | **Idea madre**: iPad sul frigo, whiteboard + chat realtime + meteo in un'unica pagina | Obsoleto, solo Google, niente PWA/offline |
| 6 | **Family Organizer** `fivestones/family-organizer` + `Rpeng666/family-organizer-all-in-one` | 20★ | Next.js + InstantDB realtime, Docker | **PIN login per device condiviso** (ogni membro fa tap sul suo avatar), dashboard "what matters now?", chores con rotazione + XP/ricompense, **allowance envelopes multi-valuta legate ai chores**, task-series scuola/homeschooling, messaggi con ack parentale, Apple Calendar import | Legato a InstantDB cloud; Nepali-date specifico; troppo scolastico-US |
| 7 | **Family Planner** `nicedreamzapp/Family-Planner` (+ `robintrepte/familyplanner` A/B weeks) | — | Skylight-inspired dashboard | **Command-center Skylight style**, **voice control + OCR lettere scolastiche → eventi + AI assistant**, temi stagionali dinamici, Chef Terry/frigo-vision → ricette, A/B weeks (affido/turni) | Codice demo, niente sync reale |

**Verdetto fork:** non forkare nessuno — Yuvomi è il più maturo ma è zero-build no-framework (faticoso per animazioni spinte) e Tribu è il più "OS" ma richiede Postgres. La sintesi migliore è un progetto nuovo **Yuvomi-compatible nelle idee, Tribu-compatible nei protocolli, OpenFamily-compatible nelle integrazioni**.

## 2. FamigliaOS — visione

```
┌─────────────────────────────────────────────────┐
│  Nextcloud (tuo) = VERITÀ per calendario+contatti│  ← CalDAV/CardDAV 2-way, auto-discovery
│  FamigliaOS = LAYER smart sopra: wall, AI, pasti │  ← SQLite locale, 1 file = tutto l'export
└─────────────────────────────────────────────────┘
```

- **Mobile-first PWA** installabile iPhone/Android/desktop, offline read-only (ultimo calendario visto, tasks, lista spesa), bottom-bar + favoriti configurabili, touch-target grandi (da Yuvomi/OpenFamily).
- **Wallboard `/wall?token=...`** fullscreen: tipografia gigante leggibile a 3m, rotazione Home → Oggi → Calendario → Pasti → Spesa → Foto, refresh 5 min, wake-lock, screensaver foto (Immich/Nextcloud Memories), token read-only revocabile per device (da Tribu/FamilyNido).
- **AI smart ma locale-first**: Ollama (default, gratis) → fallback OpenAI-compat; endpoint MCP `/mcp` per Claude Desktop; voice (Web Speech) + OCR (foto lettera scolastica → evento); "Consigli smart" spiegabili (regole + LLM solo per il testo).
- **Design**: Liquid Glass disciplinato (vetro solo su nav/overlay, superfici di lavoro opache leggibili), spring animations, overlay tintati per modulo, dark/light, temi stagionali (da Family Planner), animazioni con View Transitions + Motion One (niente framework pesanti).

## 3. Moduli v1 (12, tutti on/off)

1. **Calendario** (Nextcloud-first: 2-way CalDAV, subscription ICS, overlay festività IT, filtro per persona, visibilità per-evento, A/B weeks) 2. **Lavagna Wallboard** (token device, 6 pagine rotanti, foto-screensaver)
3. **Attività/Chores** (Kanban + ricorrenze + rotazione + punti/XP + scoreboard + premi riscattabili con PIN genitore)
4. **Spesa** (corsie, swipe, import 1-tap dal meal plan, sync HA todo + Grocy opzionale)
5. **Pasti+Ricette** (planner 7gg drag&drop, scala dosi ½×–3×, cook-mode leggibile dal fornello, import URL/PDF via AI, mirror Mealie/Tandoor)
6. **Scuola** (orario per figlio, override supplenze/gite, kit-list "domani porta…", OCR pagelle/circolari → eventi/promemoria)
7. **Budget** (entrate/uscite, limiti categoria con alert, abbonamenti, export CSV)
8. **Compleanni+Regali** (auto-eventi calendario, età, idee regalo, promemoria)
9. **Documenti+Salute** (tag, scadenze vaccini/farmaci, profilo sanitario per membro)
10. **Bacheca Famiglia** (whiteboard + messaggi con ack, come FamilyHub storico ma moderno)
11. **AI Concierge** (chat con contesto cucina/calendario, "cosa cucino col frigo?", "riassumi la settimana", voce+OCR)
12. **Sistema** (backup schedulati su WebDAV Nextcloud, API tokens scoped, OIDC opzionale, demo mode)

## 4. Stack (1 container, ~200MB, 256MB RAM)

- **Backend**: Node 22 + Express, `better-sqlite3` (1 file `/data/famiglia.db`), `ts-dav` per CalDAV/CardDAV, `node-ical` per ICS, node-cron per sync ogni 5 min, OpenAPI + `/mcp`.
- **Frontend**: Vite + vanilla TS + Tailwind? No — **pure CSS Liquid Glass** (come Yuvomi, zero dipendenze pesanti) + **Motion One** per spring + Service Worker offline + `manifest.webmanifest`. Niente React: più leggero sul tablet vecchio della cucina.
- **AI**: `OLLAMA_HOST` default `http://host.docker.internal:11434`, modello `qwen2.5:7b`; fallback `AI_BASE_URL+AI_API_KEY` OpenAI-compat; OCR: Tesseract.js on-device per testo + vision LLM per foto frigo/ricette.
- **Deploy**: `docker compose up -d` (vedi sotto). Backup = copia del `.db` + cartella documenti. Update-check solo verso GitHub releases, nient'altro esce.

## 5. Avvio rapido

```bash
cp .env.example .env   # metti NEXTCLOUD_URL, USER, APP_PASSWORD
docker compose up -d --build
# app: http://localhost:3000  | wall: http://localhost:3000/wall?token=DEMO
```

Vai su **Impostazioni → Telefono & Nextcloud** per auto-discovery CalDAV/CardDAV (come OpenFamily) e incolla l'app-password di Nextcloud.

## 6. Roadmap

- [x] v0.1 starter: server+API+sync Nextcloud+wall+PWA shell (questo repo)
- [ ] v0.2 chores gamificati + premi + PIN
- [ ] v0.3 pasti/ricette + spesa + cook-mode
- [ ] v0.4 scuola + OCR + kit-list
- [ ] v0.5 AI concierge + voce + MCP + temi stagionali
- [ ] v0.6 HA package + webhook + VTODO bidirezionale (come Tribu)

MIT. I tuoi dati restano a casa tua.
