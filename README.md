# GamerWorld-Admin

Administration dashboard for the GamerWorld blog. Static site for GitHub
Pages; it never writes content itself — it triggers GitHub Actions workflows
in `GamerWorld-Content` and (for images / oversized posts) commits through the
GitHub Contents API with **your own token**.

## Security model (read this)

- **No OAuth app is needed.** GitHub's OAuth token endpoint cannot be called
  from a browser (no CORS exchange without a `client_secret`, and a static
  site cannot hold one safely). Any "OAuth from a static page" flow is either
  fake or unsafe — so this dashboard does not pretend otherwise.
- **Sign-in = your own GitHub PAT, entered at runtime.** It is validated
  against `api.github.com/user`, kept in `sessionStorage` (or `localStorage`
  if you tick "stay signed in"), and sent only to `api.github.com`. It is
  never written into any repository, config or log.
- **Recommended token** (fine-grained): repository access **only**
  `GamerWorld-Content`, permissions **Contents: Read/Write** +
  **Actions: Read/Write**. That is the minimum that works; a classic PAT with
  `repo` scope also works.
- **The real authorization boundary is GitHub itself:** only accounts that
  can trigger `workflow_dispatch` on `GamerWorld-Content` (i.e. with
  `actions: write` there) can publish. Every write workflow *additionally*
  runs `guard.js` server-side and refuses to run unless the actor is listed
  in `admins.json` (or is the repository owner while that file is still
  unconfigured).
- `admins.json` in the content repo is the UI allowlist + server-side
  allowlist. It is public in a public repo — it is a convenience control, not
  a secret. Keep your repository collaborators empty so only you hold a
  token with access.

## Setup

1. Create the repo `GamerWorld-Admin` (public) and upload this folder's
   contents to the repository root.
2. Settings → Pages → `Deploy from a branch` → `main` / `/ (root)`.
3. Open the dashboard URL — the owner is auto-detected from
   `https://<user>.github.io/GamerWorld-Admin/`. Nothing to edit.
4. Make sure `GamerWorld-Content` exists with its workflows and Pages
   enabled.
5. Sign in with your PAT and publish.

Local development: serve this folder statically and set the owner/repo/branch
in the in-app **Settings** view (stored in that browser's localStorage only).

## What the dashboard can do

| Area | Actions | Mechanism |
| --- | --- | --- |
| Dashboard | stats (published/drafts/categories/total), workflow activity feed | Contents API + Actions API |
| Posts | create, edit, publish/unpublish, delete | `create-post.yml`, `update-post.yml`, `update-post-status.yml`, `delete-post.yml` |
| Editor | HTML toolbar, slug field, thumbnail, SEO fields, live payload size, preview | payload ≤ 55k chars → workflow; larger → direct commit + `rebuild-index.yml` |
| Media | upload, delete, manifest registration | Contents API + `upload-image.yml` (no Base64 workflow inputs) |
| Categories | view (edit file in GitHub UI) | Contents API |
| Settings | owner/repo/branch/site overrides | localStorage only |

## Publishing timeline

1. Click **Save** → workflow is queued (HTTP 204).
2. GitHub Actions validates, writes and rebuilds indexes (~1 minute).
3. GitHub Pages redeploys the content repo.
4. The public site serves the new JSON within ~10 minutes (Pages CDN
   `max-age=600`). Use **↻ Sync** in the dashboard to watch runs; the
   Activity panel links to each run.

## Files

```
index.html          app shell (login + 6 views)
css/admin.css       design system (matches the public site)
js/admin-config.js  non-secret config + auto-detection
js/util.js          escaping, toasts, slugify, formatting
js/auth.js          PAT sign-in, session, allowlist check
js/api.js           GitHub REST: reads, Contents API commits, dispatches
js/dashboard.js     views, stats, posts table, media, settings
js/editor.js        post editor + validation + preview
```
