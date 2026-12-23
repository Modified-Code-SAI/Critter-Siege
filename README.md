# Critter Siege

A 3D multiplayer tactical artillery and hero-critter evolution game in the browser, featuring smooth sculpted destructible islands, a unified Tabletop View with automatic Shot Cam, hold-to-stretch ballistics, procedural WebAudio music & SFX, and 2–4 player rooms.

**Play Live:** [https://modified-code-sai.github.io/Critter-Siege/](https://modified-code-sai.github.io/Critter-Siege/)

> **Play vs Bots** works anytime directly in your browser with zero server setup.

## Controls (Quick Guide)

| Action | Input |
| --- | --- |
| Move (Camera-Relative) | `WASD` or Arrow Keys |
| Jump / High Backflip / Glide | `Space` / `2× Space` / Hold `Space` |
| Aim | Point Mouse across the island (or click a rival tag) |
| Rotate Island / Zoom | `Right-Drag` or `Q` / `E` · `Scroll` Zoom · `Tab` Overview Zoom |
| Stretch & Fire | Hold `LMB`, Hold `Enter` / `R`, or `HOLD TO FIRE` (`RMB` / `Esc` cancels) |
| Flat Direct / High Lob Arc | `C` or Middle-Click (`MMB`) |
| Switch Gear / Overdrive | `1`–`7` |
| Armory / Utility / Special | `B` Armory · `G` Utility · `F` Retreat Foxhole / Sky Bomber Drop |
| Social & Spectator | `H` Quick Emotes · `Shift+P` Team Ping · `X` Spectator Wind Nudge |
| Tutorial / Pause / Standings / Audio | `T` Tutorial · `P` Pause · `L` Standings · `K` Announcer · `N` Music · `M` Mute · `?` Controls |

## Local Development

Requires Node.js 22+ and npm 11+.

```bash
npm install
npm run dev          # Unified dev server on :3000 (Vite + /ws, /health, /api/rooms)

# Or run server and client separately:
npm run dev:server   # Starts authoritative WebSocket room server on :3001 (/ws, /health, /api/rooms)
npm run dev:client   # Starts Vite Three.js dev server on :3000 (proxies /ws, /health, /api/rooms -> :3001)
```

Run the full verification suite (typecheck, lint, Vitest unit tests, production build):

```bash
npm run verify
```

### QA & Supply-Chain Verification

```bash
npm run qa:balance     # 100-seed deterministic bot skirmish, restart-leak & 50-seed Gauntlet/Boss balance gate
npm run qa:e2e         # Live browser visual, motion, mobile (390x844) & multi-tab WebSocket E2E runner
npm audit --omit=dev   # Audit production runtime dependencies
```

> CI workflows use 40-character SHA-pinned GitHub Actions and `npm ci --ignore-scripts`. See [`LICENSE`](./LICENSE) and [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) for license and AI/3D provenance notices.

## Online Friend Play (GitHub Pages + Remote WebSocket)

GitHub Pages serves the static 3D client. To host online 4-letter rooms for friends anywhere:

### Option 1: 1-Command Cloudflare Tunnel (No Account Needed)

Start your local room server and expose it over HTTPS/WSS:

```bash
npm run build -w shared && npm run build -w server
node server/dist/index.js
cloudflared tunnel --url http://localhost:3001
```

Open the live site with your tunnel URL attached:

```text
https://modified-code-sai.github.io/Critter-Siege/?server=https://<your-subdomain>.trycloudflare.com
```

Create a 4-letter room and click **Invite** — the copied link automatically preserves both `?room=CODE` and `&server=...` for your friends.

### Option 2: Free Cloud Deployment on Render

This repo includes a [`render.yaml`](./render.yaml) blueprint for Render's free Node web service tier:

1. Create a new Render Web Service / Blueprint pointing at this repository.
2. Once deployed (e.g. `https://critter-siege-server.onrender.com`), open:
   `https://modified-code-sai.github.io/Critter-Siege/?server=wss://critter-siege-server.onrender.com/ws`
3. Optionally set the GitHub Actions repository variable `VITE_WS_URL` to your `wss://.../ws` endpoint so GitHub Pages builds connect automatically without `?server=`.

### Option 3: Google Cloud Run (Docker)

This repo includes a production [`Dockerfile`](./Dockerfile) and [`.gcloudignore`](./.gcloudignore) for deploying `@critter/server` on Google Cloud Run:

```bash
gcloud run deploy critter-siege-server \
  --source . \
  --region us-east1 \
  --allow-unauthenticated
```

After deploying, verify the server's wire protocol version matches the client (`/health` should include `"protocolVersion":3`):

```bash
curl -s https://<your-cloud-run-service>.run.app/health
```

> **Keeping client & server in sync:** GitHub Pages redeploys the static client automatically on every push to `main`, while Cloud Run must be redeployed whenever server or `shared` protocol changes land. If the lobby displays `Server outdated (legacy)`, re-run the `gcloud run deploy` command above to restore full v3 features (4-Stage Archipelago Gauntlet & Co-op Boss, destructible rope bridges & watchtowers, Retreat Brace, Ready Up, Signature Skills, Public Room Browser, Emotes, Team Pings, and Rematch).

