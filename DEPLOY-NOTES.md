# Deploy state (30 Dec 2026, 19:10 EET)

Built and tested. Not yet live.

## Done
- Code in /workspace/hares (repo committed locally, one commit, no remote yet).
- Neon project `hares-incident` (org-proud-star-66902912, project dawn-glade-72746969, branch production,
  host ep-super-king-bnsqfqtt-pooler.c-10.us-east-2.aws.neon.tech, db neondb, role neondb_owner).
  Connection string is in /workspace/hares/.env (DATABASE_URL). Test database: hares_test.
- Schema migrated, seed run: 132 incidents, 1115 events, 33 postmortems, 64 action items, 50 alerts,
  489 audit rows, 961 health checks.
- Tests: 52 pass (18 unit + 34 integration) against hares_test.
- Local server verified: /api/health, login, /api/dashboard all answer.

## Blocked
- GitHub push: the device-flow token from the Copilot plugin client has no repo scope (403). A second
  device flow with the gh CLI client id (178c6fc778ccc68e1d6a, user code B580-D8D5) was authorized in the
  browser (sudo email code entered, /login/device/success) but the token endpoint kept answering
  `slow_down`. Re-request a fresh device code and poll every 10s+ from the start, or create a classic PAT
  at github.com/settings/tokens (repo + workflow) after the sudo code from Gmail.
- Vercel: the dashboard token dialog closed before the value could be read. Either create the token again
  and read it immediately from the dialog, or import the GitHub repo from vercel.com/new (Vercel is signed
  in via GitHub as moamen2006computer-4194) and set DATABASE_URL, AUTH_SECRET, SWEEP_TOKEN there.

## Next steps once a token exists
1. gh repo create hares-incident-desk --public --source=. --remote=origin --push
2. Vercel: import the repo, env vars DATABASE_URL (Neon pooled URL), AUTH_SECRET (32+ chars),
   SWEEP_TOKEN (32+ chars), then deploy.
3. gh secret set HARES_BASE_URL / HARES_SWEEP_TOKEN for .github/workflows/sla-sweep.yml.
4. Verify live: /api/health, login as layla@hares.app / Hares-demo-2026, dashboard, one ack, audit page.
5. Then: portfolio card + case study + video + CV line (project 31).
