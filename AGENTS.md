# Critter Siege — Git, Merge & Live Deployment Rules

Always follow these rules when pulling, committing, pushing, merging, or deploying in this repository. For copy-pasteable PowerShell procedures and troubleshooting, read [`.agents/skills/critter-siege-git-live/SKILL.md`](.agents/skills/critter-siege-git-live/SKILL.md).

## Repository & Environment

- **Remote**: `origin` → `https://github.com/Modified-Code-SAI/Critter-Siege.git` (HTTPS via Git Credential Manager; `gh` CLI authenticated as `Modified-Code-SAI`).
- **Repo-local Git config** (`.git/config`, shared across all worktrees):
  - `user.name=ModifiedCode`, `user.email=294345752+Modified-Code-SAI@users.noreply.github.com`
  - `core.autocrlf=false`, `core.eol=lf`, `core.longpaths=true`
  - `fetch.prune=true`, `push.autoSetupRemote=true`, `pull.rebase=false`
- **Line endings**: Keep all text files LF (`.gitattributes` enforces `* text=auto eol=lf`).
- **Windows shell**: In Windows PowerShell 5.1, chain commands with `;` and check `$LASTEXITCODE` — never use `&&` or `||`.

## Branching & Live Topology (`main` IS Live)

There is **no separate `live` branch**.

- **Live Client (GitHub Pages — automatic)**: Every push or merge to `main` triggers `.github/workflows/deploy-pages.yml` (**Deploy Critter Siege to GitHub Pages**) on `ubuntu-latest` (Node 22). It runs `npm ci`, runs `npm run verify` with `VITE_BASE_PATH=/Critter-Siege/` and `VITE_WS_URL=${{ vars.VITE_WS_URL }}`, copies `client/dist/index.html` to `client/dist/404.html`, uploads `client/dist`, and deploys to the `github-pages` environment (`https://modified-code-sai.github.io/Critter-Siege/`). Branch policy restricts deployment to `main`, and `concurrency.cancel-in-progress` is `false` (runs queue instead of cancelling).
- **Live Multiplayer Room Server (Google Cloud Run — explicit deploy)**: Cloud Run service `critter-siege-server` in GCP project `shattersky-5e4a6` (`1042613800890`), region `us-east1` (env `TRUST_PROXY=true`, `TRUST_PROXY_HOPS=1`). GitHub Actions variable `VITE_WS_URL` points to `wss://critter-siege-server-1042613800890.us-east1.run.app/ws`, and health JSON is served at `https://critter-siege-server-1042613800890.us-east1.run.app/health`. **Important**: `deploy-pages.yml` does **not** auto-deploy Cloud Run; whenever `server/`, `shared/`, `Dockerfile`, or server dependencies change on `main`, Cloud Run must be redeployed separately so `/health` `protocolVersion` stays in sync with `PROTOCOL_VERSION` in `shared/src/protocol.ts`.

## Mandatory Pull, Push, Merge, Worktree & Live Rules

1. **Sync before branching or merging**:
   - **Primary checkout** (`C:\Users\austi\.gemini\antigravity\Games\Critter Siege`):
     `git fetch --prune origin; git checkout main; git pull --ff-only origin main`
   - **Isolated Git worktree** (`git rev-parse --git-dir` differs from `git rev-parse --git-common-dir`):
     Stay on the worktree branch and sync via `git fetch --prune origin; git merge origin/main`. **Never** run `git checkout main` inside a worktree while `main` is checked out in the primary folder.
   - Run `npm ci` if `package-lock.json` changed.
2. **Never force-push `main`** — `main` has no GitHub branch protection.
3. **Validate locally before pushing or merging to `main`**:
   - Run `npm run verify` (`typecheck`, `lint`, `test`, `build`).
4. **Two merge paths to `main` / live**:
   - **PR flow (recommended & worktree-safe)**: push the feature branch (`git push -u origin HEAD`), open a PR (`gh pr create --base main`), merge (`gh pr merge <num> --squash --delete-branch` or `--merge`), then fast-forward the primary checkout if clean.
   - **Direct merge to `main` (primary checkout only, when the user explicitly asks)**: `git fetch --prune origin; git checkout main; git pull --ff-only origin main; git merge --no-ff <branch>` -> `npm run verify` -> `git push origin main`.
5. **Always verify live after any push/merge to `main`**:
   - Watch the `Deploy Critter Siege to GitHub Pages` run (`gh run list` + `gh run watch <run-id> --exit-status`).
   - Confirm `https://modified-code-sai.github.io/Critter-Siege/` returns HTTP `200`.
   - Confirm `https://critter-siege-server-1042613800890.us-east1.run.app/health` returns `ok: true` and `protocolVersion` matches `PROTOCOL_VERSION` in `shared/src/protocol.ts`.
6. **Cloud Run deployment safety**:
   - Never run `gcloud run deploy` unless the user explicitly asks to redeploy the live server — redeploying immediately disconnects active online rooms.
   - When deploying, validate syntax via `gcloud help run deploy` first, pass explicit `--project=shattersky-5e4a6 --region=us-east1 --quiet`, and verify `/health` afterward.
