# SoundCloud TV

Your phone is the remote. The TV is the stereo. No app, no casting dialog — one four-character code.

SoundCloud's player is a web widget, which means an old Samsung Tizen TV can play it at all. It cannot reasonable run a search UI with a remote control, though. So the TV shows a single now-playing screen, and the phone does the searching, the playlist digging, and the queueing.

```
phone  ──search / queue / transport──▶  server (owns the queue)  ◀──long-poll──  TV (executes)
```

- **The phone never talks to the TV.** It posts commands to the server.
- **The TV never owns state.** It long-polls for commands and reports what the widget is doing.
- **The server owns the queue** and validates every track, so a reload on the TV cannot desync anything.
- **Search is proxied.** SoundCloud's `client_id` never reaches a client.

## Pages

| Path | What it is |
| --- | --- |
| `/` | Product page: hero, device previews (`?demo=1`), how it works |
| `/remote` | Phone remote: Search · Playlists · Account · Recent |
| `/tv` | TV screen: now playing, artwork, transport, pairing code, diagnostics |
| `/tv?room=ABCD` | Pin the TV to a room (the code persists in `localStorage` otherwise) |
| `/*?demo=1` | Static previews used by the landing page — no relay, no room created |

## The remote

- **Search** — tracks, debounced, plus paste-a-link. Tapping a result sends the whole result list as the queue, so *next* keeps playing.
- **Playlists** — search SoundCloud sets, open one, *Play playlist* or tap any track. The set becomes the queue.
- **Account** — type `soundcloud.com/username` (or just the username) to import that profile's public likes and playlists. No OAuth: only what a logged-out visitor can already see.
- **Recent** — everything the TV has loaded in this room, newest first, deduplicated, tap to replay.

## API

All responses are JSON. All bodies are `application/json`.

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/search?q=&kind=tracks\|playlists` | GET | Track or playlist search (server-side, rate limited) |
| `/api/resolve?url=` | GET | One SoundCloud link → a validated track |
| `/api/playlist?id=\|url=` | GET | A set and its tracks |
| `/api/account?q=` | GET | A public profile's likes + playlists |
| `/api/history?room=` | GET | Recently played tracks for a room |
| `/api/stream?room=&id=` | GET | 302 to a signed, playable stream URL for one track |
| `/api/state?room=` | GET | Snapshot: track, queue, volume, `tvOnline`, `tvPlaying` |
| `/api/cmd` | POST | `play` (queue + index), `toggle`, `next`, `prev`, `volume`, `stop` |
| `/api/poll?room=&since=&boot=1` | GET | TV long-poll; returns commands after `since` |
| `/api/report` | POST | TV → server: `state`, `finished`, `error` |

Rooms are `^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$` — the ambiguous `I O 0 1` are excluded because people read these codes off a TV across a room. The code is the only secret, so it is also the only capability: anyone with the code can control that room.

Queues are capped at 200 tracks, titles at 180 characters, and every track URL must be `https://soundcloud.com/...` with artwork from `i*.sndcdn.com`. The TV accepts labelled commands only; it cannot ask the server to run arbitrary code.

## Local development

```bash
node server.js          # http://localhost:8080
```

No install step, no dependencies. `server.js` serves `public/` with clean URLs and routes `/api/*` to the `api/` handlers.

Run it, open `/tv` on the TV (or a browser), click **Start listening** once, then open `/remote` on your phone and type the code.

Without Redis the server uses a process-local `Map`. That is fine locally and **not** durable across serverless instances — see below.

## Deploying to Vercel

```bash
vercel deploy --prod
```

Environment variables:

| Variable | Required | Notes |
| --- | --- | --- |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | Strongly recommended | Upstash Redis over REST. On Vercel: Storage → Marketplace → Upstash. `UPSTASH_REDIS_REST_URL` / `_TOKEN` also work. |
| `SC_CLIENT_ID` | Optional | Pins SoundCloud's public client id. Without it, the id is scraped from `soundcloud.com` asset bundles and cached for 24h. |
| `TRANSCODER_URL` | For Tizen TVs | Base URL of the Render transcoder (below). When set, `/api/stream` redirects to its MP3 stream instead of SoundCloud's HLS playlist. |

### Transcoder (Render) — real audio on old Tizen

SoundCloud tracks are HLS-only now and Tizen 2.3 rejects HLS (`MEDIA_ERR_SRC_NOT_SUPPORTED`) in both `<audio>` and `<video>`; MSE playback also reaches "playing" silently on that engine. The reliable path is a plain MP3: `transcoder/` is a tiny always-on Node service that resolves a track's signed HLS playlist and runs ffmpeg (`libmp3lame`, 128k) into the HTTP response.

Deploy it on Render (free plan is enough for one TV):

1. Push this repo to GitHub (it is not a git repo yet: `git init && git add -A && git commit -m init`, then push).
2. Render dashboard → **New + → Blueprint** → select the repo. `render.yaml` provisions `soundcloud-tv-transcoder` from `transcoder/Dockerfile` automatically.
3. Once deployed, open `https://<service>.onrender.com/health` — expect `{"ok":true,...}`.
4. Set the same URL as `TRANSCODER_URL` on the Vercel project (Production env), then redeploy the main app.

Notes: free instances spin down when idle; the TV pings `/health` on page load to wake it, and the first track after a long idle gap can take up to ~50s to start. `MAX_STREAMS` (default 2) caps concurrent transcodes. The `/stream/:id` endpoint is unauthenticated by design (a media element cannot send headers) — anyone who knows the URL and a track id can stream it, which is acceptable for a personal setup and worth knowing before sharing the URL. Locally: `node transcoder/server.js` (needs ffmpeg on PATH).

**About durability:** Vercel functions are stateless. Without a Redis URL the store falls back to an in-memory `Map`, which only works while one warm instance happens to serve both the phone and the TV. A production deploy needs Upstash for a room to survive between requests. The code paths are identical; only the driver changes.

`vercel.json` sets `cleanUrls`, a 20s max duration (the TV long-poll holds for 15s), and `X-Frame-Options: SAMEORIGIN` so the landing page can embed the preview iframes.

## The TV is the constraint

`public/js/tv.js` is written for a Tizen 2.3 browser from 2015, and `public/styles/tv.css` is too: fixed pixel sizes, floats, solid colours — no CSS variables, `clamp()`, grid or flex `gap`, all of which that engine silently drops (the first version of this page rendered collapsed on a real set for exactly that reason).

- ES5 only: `var`, no arrows, no template literals, no `Promise`, no `fetch`, no `URLSearchParams`.
- `XMLHttpRequest` for the long-poll.
- Playback tries, in order: native media from `/api/stream` (the Render transcoder's MP3 when `TRANSCODER_URL` is set, otherwise SoundCloud's signed HLS), then MSE via a vendored ES5 hls.js build, then the SoundCloud widget iframe shown for real in the corner. A hidden widget iframe gets muted/throttled by old Tizen — the progress bar moved but no sound came out.
- Autoplay is blocked until a real user gesture, hence the **Start listening** overlay.
- The widget occasionally emits a spurious `pause` while loading; the TV nudges it back once instead of reporting a stall.
- Everything arriving from the widget is treated as untrusted data, never as code.

If audio is silent, open **Diagnostics** on the TV (`L` key, or the footer button) and use *Re-send play* / *Reload widget*.

## Layout

```
api/            serverless handlers (search, resolve, playlist, account, history, state, cmd, poll, report)
lib/http.js     small response/validation/rate-limit helpers
lib/sc.js       client_id scraping, search, resolve, playlists, profiles
lib/store.js    Redis REST driver, with a Map fallback
lib/room.js     queue model, validation, history, command application
├── transcoder/     Render service: HLS -> MP3 via ffmpeg (Dockerfile, render.yaml at root)
public/         index, remote, tv, 404 + styles + scripts
mockups/        earlier static mockups, kept for reference
server.js       local dev server
```

## Limits and honest caveats

- Uses SoundCloud's public API and player widget. Not affiliated with SoundCloud.
- Playback depends on tracks being streamable by the widget; region-locked or removed tracks surface as "Not streamable".
- Any track with `downloadable`/`streamable` restrictions still loads, but the widget decides whether it plays.
- Rooms expire after 8 hours of inactivity. History keeps the last 60 loads and shows at most 40 unique tracks.
- The relay is not end-to-end encrypted beyond HTTPS, and the room code is a bearer token by design.
