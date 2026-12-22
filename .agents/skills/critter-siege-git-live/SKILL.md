---
name: critter-siege-git-live
description: >-
  Use whenever pulling, branching, committing, pushing, syncing isolated Git
  worktrees, opening or merging PRs, merging to main, verifying GitHub Pages
  live rollout, checking or redeploying the Cloud Run room server, or
  troubleshooting Critter Siege CI.
---

# Critter Siege Git, Merge & Live Rollout Playbook

All commands below assume **Windows PowerShell 5.1** (chain with `;` and check `$LASTEXITCODE`; do not use `&&` or `||`).

Remember: **there is no separate `live` branch.** Pushing or merging to `main` triggers `.github/workflows/deploy-pages.yml` (**Deploy Critter Siege to GitHub Pages**). The Cloud Run multiplayer server (`critter-siege-server`) is deployed **separately** when `server/`, `shared/`, `Dockerfile`, or server dependencies change.

## 1. Sync & Pull Latest `main`

First detect whether you are in the primary checkout or an isolated Git worktree:

```powershell
$gitDir = (Resolve-Path (git rev-parse --git-dir)).Path
$commonDir = (Resolve-Path (git rev-parse --git-common-dir)).Path
$isWorktree = $gitDir -ne $commonDir
Write-Output ("isWorktree=" + $isWorktree + " branch=" + (git branch --show-current))
```

### Primary Checkout (`C:\Users\austi\.gemini\antigravity\Games\Critter Siege`)

```powershell
git status --short
git fetch --prune origin; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git checkout main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git pull --ff-only origin main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

- If `package-lock.json` changed during the pull, run `npm ci --no-audit --no-fund`.
- If `git pull --ff-only` fails because local `main` diverged:
  - Inspect commits with `git log --oneline origin/main..main` and `git log --oneline main..origin/main`.
  - Preserve local-only commits on a backup branch (`git branch backup/local-main`), verify the backup exists, then reset local `main` to `origin/main` (or ask the user first) and merge/rebase cleanly. **Never force-push `main`.**

### Isolated Git Worktree (`$isWorktree -eq $true`)

Do **not** run `git checkout main` in a worktree while `main` is checked out in the primary folder — Git blocks checking out the same branch in two worktrees. Instead, stay on your worktree branch and sync against `origin/main`:

```powershell
git status --short
git fetch --prune origin; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git merge origin/main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

- Run `npm ci --no-audit --no-fund` if `package-lock.json` changed.
- Resolve any merge conflicts on the worktree branch, re-run `npm run verify`, and commit cleanly.

## 2. Check Identity, Auth, Worktrees & Line Endings

```powershell
git config --local --list | Select-String -Pattern "user\.|autocrlf|eol|longpaths|prune|autosetupremote|pull\.rebase"
gh auth status
git worktree list
git status --short
git ls-files --eol | Select-String -Pattern "w/crlf"
```

Expected local values (set in `.git/config`, inherited by all worktrees):
- `user.name=ModifiedCode`
- `user.email=294345752+Modified-Code-SAI@users.noreply.github.com`
- `core.autocrlf=false`, `core.eol=lf`, `core.longpaths=true`
- `fetch.prune=true`, `push.autosetupremote=true`, `pull.rebase=false`

`git ls-files --eol` should report no tracked text files with `w/crlf`.

## 3. Branch & Push Work

```powershell
git fetch --prune origin; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git checkout -b feat/<short-name> origin/main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
# ... make edits ...
git status --short
git diff --stat
git add <specific-files>
git commit -m "feat: <clear summary>"
git push -u origin HEAD; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

(`git push -u origin HEAD` works identically in the primary checkout and in any isolated worktree.)

## 4. Pre-Merge Validation Checklist

Run before pushing or merging to `main`:

```powershell
npm run verify; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

Optional GitHub Pages base-path parity build (matches `deploy-pages.yml`):

```powershell
$env:VITE_BASE_PATH = "/Critter-Siege/"
npm run build -w @critter/client; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Remove-Item Env:VITE_BASE_PATH
```

Check whether backend/protocol files changed relative to `origin/main` (determines if Cloud Run also needs a follow-up deploy after merging to `main`):

```powershell
git diff --name-only origin/main...HEAD | Select-String -Pattern "^(server/|shared/|Dockerfile|\.gcloudignore|package(-lock)?\.json)"
```

## 5. Merge to `main` (and Live)

### Path A: Pull Request Flow (Recommended & Worktree-Safe)

```powershell
# Ensure branch is pushed
git push -u origin HEAD; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Open PR against main
gh pr create --base main --title "<title>" --body "<summary>"

# Merge via GitHub (server-side; safe even while primary checkout holds main)
gh pr merge <pr-number> --squash --delete-branch
# (or --merge to preserve individual commits)
```

Note: `.github/workflows/deploy-pages.yml` triggers on `push` to `main` (and `workflow_dispatch`), so PRs run no Pages check beforehand — always run `npm run verify` locally before merging. After merging, fast-forward the primary checkout when clean:

```powershell
$primary = "C:\Users\austi\.gemini\antigravity\Games\Critter Siege"
if (-not (git -C $primary status --short)) {
  git -C $primary fetch --prune origin
  git -C $primary pull --ff-only origin main
}
```

### Path B: Direct Local Merge to `main` (Primary Checkout Only)

Use **only** when the user explicitly requests pushing or merging directly to `main`/live:

```powershell
git fetch --prune origin; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git checkout main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git pull --ff-only origin main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git merge --no-ff <branch>; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run verify; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
git push origin main; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
```

## 6. Watch & Verify Live Rollout

Find the `Deploy Critter Siege to GitHub Pages` run matching your merged `main` SHA and watch it finish (`concurrency.cancel-in-progress` is `false`, so queued runs complete in order):

```powershell
$sha = git rev-parse origin/main
Write-Output ("Checking run for SHA: " + $sha)
gh run list --workflow "Deploy Critter Siege to GitHub Pages" --branch main --limit 5 --json databaseId,headSha,status,conclusion,url
gh run watch <run-id> --exit-status
```

Verify both live endpoints and wire-protocol parity:

```powershell
$pages = Invoke-WebRequest -Uri "https://modified-code-sai.github.io/Critter-Siege/" -UseBasicParsing -TimeoutSec 15
Write-Output ("Pages HTTP=" + $pages.StatusCode)

$health = Invoke-RestMethod -Uri "https://critter-siege-server-1042613800890.us-east1.run.app/health" -TimeoutSec 15
$protoLine = Select-String -Path "shared/src/protocol.ts" -Pattern "export const PROTOCOL_VERSION\s*=\s*(\d+)"
$localProto = [int]$protoLine.Matches[0].Groups[1].Value
Write-Output ("Server ok=" + $health.ok + " serverProtocol=" + $health.protocolVersion + " localProtocol=" + $localProto)
```

Expected:
- `Pages HTTP=200`
- `Server ok=True` and `serverProtocol` equals `localProtocol`.

## 7. Deploying Cloud Run Server Updates (Explicit User Request Only)

`deploy-pages.yml` does **not** redeploy Cloud Run. Never run `gcloud run deploy` unless the user explicitly asks — redeploying immediately disconnects active online rooms.

When the user asks to redeploy `critter-siege-server` after `server/`, `shared/`, or `Dockerfile` changes land on `main`:

1. Validate leaf-level CLI syntax first: `gcloud help run deploy`.
2. Deploy from the clean, synced `main` checkout:

```powershell
gcloud run deploy critter-siege-server --source=. --project=shattersky-5e4a6 --region=us-east1 --allow-unauthenticated --quiet
```

3. Re-run the `/health` check in Section 6 and confirm `protocolVersion` matches `shared/src/protocol.ts`.

## 8. Troubleshooting

- **`fatal: 'main' is already used by worktree at ...`**: You are inside an isolated Git worktree. Stay on your branch, run `git fetch --prune origin; git merge origin/main`, and merge via Path A (`gh pr create` / `gh pr merge`).
- **Failed GitHub Pages workflow**:
  ```powershell
  gh run view <run-id>
  gh run view <run-id> --log-failed
  ```
- **CRLF line-ending drift**: Confirm `.gitattributes` is committed and `core.autocrlf=false`, `core.eol=lf`. If an editor wrote CRLF, renormalize with `git add --renormalize .` after inspecting `git diff`.
- **`Server outdated (legacy)` in the live lobby**: Check `serverProtocol` vs `localProtocol` in Section 6. Ask the user for explicit approval to redeploy Cloud Run using Section 7.
- **Diverged local `main`**: Do not force-push `main`. Save local commits on `git branch backup/local-main`, verify the branch points to your commits, reset local `main` to `origin/main` (confirming with the user if unsure), and bring changes back through a feature branch or PR.

## 9. Key Files Reference

| File | Purpose |
| --- | --- |
| `.github/workflows/deploy-pages.yml` | Builds (`npm run verify`) and publishes `client/dist` to GitHub Pages on `main` |
| `shared/src/protocol.ts` | Defines `PROTOCOL_VERSION` checked against Cloud Run `/health` |
| `server/src/index.ts` | Serves `/health`, `/api/rooms`, and `/ws` for the authoritative room server |
| `client/vite.config.ts` | Vite config honoring `VITE_BASE_PATH` and `/ws`, `/health`, `/api/rooms` proxies |
| `Dockerfile` / `.gcloudignore` | Production container build and source upload filter for Cloud Run |
| `render.yaml` | Optional Render free-tier blueprint for `@critter/server` |
| `.gitattributes` | Enforces LF line endings for text files and marks binary assets |
| `package.json` | Workspace scripts (`verify`, `typecheck`, `lint`, `test`, `build`, `dev`) |
