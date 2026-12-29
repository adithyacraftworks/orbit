# Orbit - YouTube downloader (Render free tier)

- `backend/`  FastAPI + yt-dlp + FFmpeg + Deno (Docker). One job at a time, ephemeral /tmp storage.
- `frontend/` Static site (no build step). `config.js` is regenerated at build time from `API_URL`.
- `render.yaml` Render Blueprint (free web service + free static site, no disks/DBs).

## Deploy
1. Push this folder to a new GitHub repo.
2. Render dashboard -> New -> Blueprint -> pick the repo -> Apply.
3. If Render gives the services different URLs than `orbit-api.onrender.com` / `orbit-web.onrender.com`
   (names are global), set: static site env `API_URL` = API URL, API env `ALLOWED_ORIGINS` = site URL. Redeploy both.
4. Open the site. The first request wakes the API (~1 min).

## Limits (env vars on the API service)
No cap on how many videos/formats you select. Each request gets a budget instead: JOB_BUDGET_MB=700 of temp space and JOB_TIME_SEC=1500.
When the budget runs low, Orbit finishes what it can, packages it, and lists which items were downloaded and which were skipped.
Other: RETENTION_MIN=15, MAX_QUEUE=4, LIST_LIMIT=300 (max items read from a playlist/channel).

## Known free-tier caveat
YouTube often blocks datacenter IPs ("Sign in to confirm you're not a bot"). If that happens on Render, analysis fails with a clear message.
Cookies are deliberately not supported. An optional `YTDLP_PROXY` env var exists if you have a proxy you're entitled to use.

## Refresh-safe downloads
The browser remembers your active downloads (localStorage) and the chosen folder (IndexedDB). After a refresh or reopening the page, Orbit
reconnects, keeps progress going, and auto-saves anything that finished while you were away. "Stop & delete" cancels a job and removes its files.
Note: if the page stays closed, nothing pings the free server and Render may put it to sleep (~15 min idle), which loses in-progress jobs.
