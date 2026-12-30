"""Orbit API - FastAPI + yt-dlp + FFmpeg. Designed for Render's free tier:
one worker, one download at a time, ephemeral /tmp storage, aggressive cleanup."""
import asyncio
import json
import logging
import os
import re
import secrets
import shutil
import threading
import time
import zipfile
from collections import defaultdict, deque
from pathlib import Path
from queue import Queue
from typing import Literal, Optional
from urllib.parse import parse_qs, urlparse

import yt_dlp
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field, field_validator

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("orbit")

WORK = Path(os.getenv("WORK_DIR", "/tmp/orbit"))
ORIGINS = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "*").split(",") if o.strip()]
# No fixed per-file / per-selection caps. Each request instead gets a space + time budget;
# when it runs low, Orbit keeps what finished and reports what was skipped.
JOB_BUDGET_MB = int(os.getenv("JOB_BUDGET_MB", "700"))
JOB_TIME_SEC = int(os.getenv("JOB_TIME_SEC", "1500"))
MAX_HEIGHT = int(os.getenv("MAX_HEIGHT", "4320"))
MAX_DURATION = int(os.getenv("MAX_DURATION_SEC", "0"))  # 0 = no length cap
LIST_LIMIT = int(os.getenv("LIST_LIMIT", "300"))
DISK_RESERVE = 150 * 1048576
RETENTION = int(os.getenv("RETENTION_MIN", "15")) * 60
MAX_QUEUE = int(os.getenv("MAX_QUEUE", "4"))
MAX_DISK_MB = int(os.getenv("MAX_DISK_MB", "1200"))
PROXY = os.getenv("YTDLP_PROXY") or None  # optional, only if you supply one

ANSI = re.compile(r"\x1b\[[0-9;]*m")
HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
VID = re.compile(r"^[\w-]{11}$")
LIST = re.compile(r"^[\w-]{10,64}$")
FMT_ID = re.compile(r"^[\w.\-+]{1,40}$")
LANG = re.compile(r"^[A-Za-z0-9\-_]{2,24}$")


class JobError(Exception):
    pass


class BudgetError(JobError):
    """Item skipped because the request ran out of space or time."""


class TimeUp(BudgetError):
    pass


def dir_bytes(d: Path) -> int:
    return sum(f.stat().st_size for f in d.rglob("*") if f.is_file()) if d.exists() else 0


# ---------------------------------------------------------------- validation
CH_TABS = {"videos", "shorts", "streams", "live", "featured"}
CHANNEL = re.compile(r"^/(@[\w.\-%]{1,80}|channel/UC[\w-]{20,24}|c/[\w.\-%]{1,80}|user/[\w.\-%]{1,80})(?:/([a-z]+))?/?$")


def parse_url(raw: str) -> dict:
    raw = raw.strip()
    if raw.startswith("@"):
        raw = "https://www.youtube.com/" + raw
    elif re.match(r"^((www|m|music)\.)?(youtube\.com|youtu\.be)/", raw, re.I):
        raw = "https://" + raw
    p = urlparse(raw)
    host = (p.hostname or "").lower()
    if p.scheme not in ("http", "https") or host not in HOSTS or p.username or p.port:
        raise ValueError("Only youtube.com and youtu.be links (or an @channel name) are supported.")
    q = parse_qs(p.query)
    path = p.path
    lst = (q.get("list") or [""])[0]
    m = CHANNEL.match(path) if host != "youtu.be" else None
    if m:
        base, tab = m.group(1), m.group(2) or "videos"
        if tab not in CH_TABS:
            raise ValueError("Use a channel's Videos, Shorts or Live page, or its main page.")
        tab = {"live": "streams", "featured": "videos"}.get(tab, tab)
        return {"kind": "playlist", "url": f"https://www.youtube.com/{base}/{tab}", "channel": True, "tab": tab, "base": base}
    vid = None
    if host == "youtu.be":
        vid = path.strip("/").split("/")[0]
    elif path == "/watch":
        vid = (q.get("v") or [""])[0]
    elif path.startswith(("/shorts/", "/embed/", "/live/", "/v/")):
        parts = path.split("/")
        vid = parts[2] if len(parts) > 2 else ""
    if vid and VID.match(vid):
        return {"kind": "video", "url": f"https://www.youtube.com/watch?v={vid}"}
    if path in ("/playlist", "/watch") and LIST.match(lst):
        return {"kind": "playlist", "url": f"https://www.youtube.com/playlist?list={lst}"}
    raise ValueError("That doesn't look like a YouTube video, short, playlist or channel link.")


_hits: dict = defaultdict(deque)


def limit(request: Request, key: str, n: int, window: int):
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "x")).split(",")[0].strip()
    dq = _hits[(key, ip)]
    now = time.time()
    while dq and now - dq[0] > window:
        dq.popleft()
    if len(dq) >= n:
        raise HTTPException(429, "Too many requests. Please wait a minute and try again.")
    dq.append(now)


def friendly(e) -> str:
    m = re.sub(r"^ERROR:\s*", "", ANSI.sub("", str(e))).strip()
    low = m.lower()
    if "sign in to confirm" in low or "not a bot" in low:
        return ("YouTube is asking this server to prove it isn't a bot, so it can't read this video right now. "
                "This often happens with cloud hosting IP addresses. Try again later.")
    if "failed to extract any player response" in low or "unable to extract" in low:
        return ("YouTube isn't returning a playable response to this server for that video. This usually means YouTube is "
                "blocking the hosting provider's IP address (common on free cloud servers) or the downloader needs updating, "
                "not that your link is wrong. Try again later or try another video.")
    if "private video" in low:
        return "This video is private."
    if "members-only" in low or "join this channel" in low:
        return "This video is for channel members only."
    if "drm" in low:
        return "This video is DRM-protected and can't be downloaded."
    if "video unavailable" in low or "this video is not available" in low:
        return "This video is unavailable."
    if "requested format is not available" in low:
        return "That format isn't available for this video."
    return (m[:300] or "Something went wrong while processing this video.")


_client: list | None = None  # YouTube player client that last worked; reused for downloads
RETRY_HINTS = ("player response", "sign in to confirm", "not a bot", "po token", "confirm your age", "requested format")
CLIENT_CHAIN = [None, ["tv"], ["android_vr"], ["web_safari"], ["mweb"]]


def base_opts() -> dict:
    o = {"quiet": True, "no_warnings": True, "noplaylist": True, "socket_timeout": 20,
         "retries": 3, "noprogress": True, "windowsfilenames": True}
    if PROXY:
        o["proxy"] = PROXY
    if _client:
        o["extractor_args"] = {"youtube": {"player_client": _client}}
    return o


# ------------------------------------------------------------------ analysis
_analyze_slots = threading.BoundedSemaphore(2)


def _extract(url: str, flat: bool):
    global _client
    if not _analyze_slots.acquire(timeout=30):
        raise JobError("The server is busy. Please try again in a moment.")
    try:
        last = None
        for clients in ([None] if flat else CLIENT_CHAIN):
            o = base_opts()
            if clients:
                o["extractor_args"] = {"youtube": {"player_client": clients}}
            elif clients is None and not flat:
                o.pop("extractor_args", None)  # first try: yt-dlp defaults
            if flat:
                o.update(extract_flat="in_playlist", noplaylist=False, playlistend=LIST_LIMIT)
            try:
                with yt_dlp.YoutubeDL(o) as y:
                    info = y.extract_info(url, download=False)
                if clients:
                    _client = clients
                    log.info("player client %s worked", clients)
                return info
            except yt_dlp.utils.DownloadError as e:
                log.warning("extract failed (client=%s): %s", clients or "default", ANSI.sub("", str(e))[:300])
                if not any(k in str(e).lower() for k in RETRY_HINTS):
                    raise  # private/unavailable/etc. won't be fixed by another client
                last = e
        raise last
    finally:
        _analyze_slots.release()


def summarize_video(info: dict) -> dict:
    video, audio, capped = {}, {}, False
    for f in info.get("formats") or []:
        vc, ac = f.get("vcodec") or "none", f.get("acodec") or "none"
        size = f.get("filesize") or f.get("filesize_approx")
        if vc != "none" and f.get("height"):
            if f["height"] > MAX_HEIGHT:
                capped = True
                continue
            key = (f["height"], f.get("fps") or 0, f.get("ext"), vc.split(".")[0])
            row = {"id": f["format_id"], "height": f["height"], "fps": f.get("fps"), "ext": f.get("ext"),
                   "vcodec": vc.split(".")[0], "size": size, "has_audio": ac != "none", "tbr": f.get("tbr") or 0}
            if key not in video or row["tbr"] > video[key]["tbr"]:
                video[key] = row
        elif ac != "none" and vc == "none":
            audio[f["format_id"]] = {"id": f["format_id"], "ext": f.get("ext"), "acodec": ac.split(".")[0],
                                     "abr": f.get("abr"), "size": size, "lang": f.get("language")}
    vids = sorted(video.values(), key=lambda r: (-r["height"], -(r["fps"] or 0), -r["tbr"]))
    auds = sorted(audio.values(), key=lambda r: -(r["abr"] or 0))

    def langs(d):
        out = []
        for code, tracks in (d or {}).items():
            if code == "live_chat" or not tracks:
                continue
            out.append({"code": code, "name": tracks[0].get("name") or code})
        return sorted(out, key=lambda x: x["name"].lower())

    ch = info.get("chapters") or []
    return {
        "kind": "video", "id": info.get("id"), "title": info.get("title"), "channel": info.get("channel") or info.get("uploader"),
        "duration": info.get("duration"), "upload_date": info.get("upload_date"), "thumbnail": info.get("thumbnail"),
        "description": (info.get("description") or "")[:1200], "view_count": info.get("view_count"),
        "is_live": bool(info.get("is_live")), "videos": vids, "audios": auds,
        "subtitles": langs(info.get("subtitles")), "captions": langs(info.get("automatic_captions")),
        "extras": {"thumbnail": bool(info.get("thumbnail")), "description": bool(info.get("description")),
                   "chapters": len(ch), "metadata": True},
        "limits": {"max_height": MAX_HEIGHT, "height_capped": capped, "job_budget_mb": JOB_BUDGET_MB,
                   "job_time_min": JOB_TIME_SEC // 60},
    }


def summarize_playlist(info: dict, p: dict | None = None) -> dict:
    p = p or {}
    items = []
    for e in info.get("entries") or []:
        if not e or not e.get("id") or not VID.match(e["id"]):
            continue
        th = e.get("thumbnails") or []
        items.append({"id": e["id"], "title": e.get("title"), "duration": e.get("duration"),
                      "channel": e.get("channel") or e.get("uploader"),
                      "thumbnail": th[-1]["url"] if th else f"https://i.ytimg.com/vi/{e['id']}/mqdefault.jpg",
                      "url": f"https://www.youtube.com/watch?v={e['id']}"})
    return {"kind": "playlist", "title": info.get("title"), "channel": info.get("channel") or info.get("uploader"),
            "entries": items, "is_channel": bool(p.get("channel")), "tab": p.get("tab"), "base": p.get("base"), "limits": {"max_height": MAX_HEIGHT, "job_budget_mb": JOB_BUDGET_MB,
                                         "job_time_min": JOB_TIME_SEC // 60}}


# ---------------------------------------------------------------------- jobs
class Sel(BaseModel):
    type: Literal["video", "audio", "subs", "thumbnail", "metadata", "description", "chapters"]
    format_id: Optional[str] = None
    height: Optional[int] = Field(default=None, ge=100, le=4320)
    container: Literal["mp4", "mkv", "webm"] = "mp4"
    with_audio: bool = True
    codec: Literal["original", "mp3", "m4a", "wav", "flac", "opus"] = "original"
    quality: str = "0"
    langs: list[str] = []
    auto: bool = False
    fmt: Literal["srt", "vtt", "ass"] = "srt"
    label: str = Field(default="", max_length=120)

    @field_validator("format_id")
    @classmethod
    def _fid(cls, v):
        if v is not None and not FMT_ID.match(v):
            raise ValueError("bad format id")
        return v

    @field_validator("quality")
    @classmethod
    def _q(cls, v):
        if not re.match(r"^\d{1,3}$", v):
            raise ValueError("bad quality")
        return v

    @field_validator("langs")
    @classmethod
    def _l(cls, v):
        if len(v) > 40 or any(not LANG.match(x) for x in v):
            raise ValueError("bad language")
        return v


class DownloadReq(BaseModel):
    urls: list[str] = Field(min_length=1, max_length=500)
    selections: list[Sel] = Field(min_length=1, max_length=100)
    titles: list[str] = Field(default=[], max_length=500)


class AnalyzeReq(BaseModel):
    url: str = Field(max_length=400)


class Job:
    def __init__(self, items):
        self.id = secrets.token_urlsafe(18)
        self.dir = WORK / self.id
        self.created = time.time()
        self.finished = None
        self.status = "waiting"
        self.stage = "Waiting in queue"
        self.items = items
        self.files = []
        self.error = None
        self.cancel = threading.Event()

    def snap(self):
        if self.status in ("done",):
            overall = 100
        elif self.status == "packaging":
            overall = 99
        else:
            overall = sum(100 if i["status"] in ("completed", "failed", "skipped", "cancelled") else i["progress"] for i in self.items) / max(len(self.items), 1)
            overall = min(overall, 98)
        pos = 0
        if self.status == "waiting":
            pos = 1 + sum(1 for j in list(JOBS.values()) if j.status == "waiting" and j.created < self.created)
            pos += sum(1 for j in list(JOBS.values()) if j.status in ("running", "packaging"))
        return {"id": self.id, "status": self.status, "stage": self.stage, "progress": round(overall, 1),
                "queue_position": pos, "error": self.error,
                "summary": {"total": len(self.items), **{k: sum(1 for i in self.items if i["status"] == k) for k in ("completed", "failed", "skipped")}}, "expires_in": (max(0, int(RETENTION - (time.time() - self.finished))) if self.finished else None),
                "items": [{k: v for k, v in i.items() if not k.startswith("_")} for i in self.items],
                "files": [{"id": f["id"], "name": f["name"], "size": f["size"]} for f in self.files]}


JOBS: dict[str, Job] = {}
QUEUE: Queue = Queue()


def run_item(job: Job, item: dict, idx: int, used_prev: int, deadline: float):
    budget = JOB_BUDGET_MB * 1048576
    sel: Sel = item["_sel"]
    out = job.dir / f"i{idx}"
    out.mkdir(parents=True, exist_ok=True)
    item["status"] = "analyzing"
    done_parts, reasons, parts = set(), [], {}

    def hook(d):
        if job.cancel.is_set():
            raise yt_dlp.utils.DownloadCancelled("cancelled")
        if d["status"] == "downloading":
            info = d.get("info_dict") or {}
            n = max(len(info.get("requested_formats") or []), 1)
            total = d.get("total_bytes") or d.get("total_bytes_estimate")
            down = d.get("downloaded_bytes") or 0
            parts[d.get("filename")] = down
            if time.time() > deadline:
                raise TimeUp("Skipped: this request's time budget ran out.")
            if shutil.disk_usage(WORK).free < DISK_RESERVE or used_prev + sum(parts.values()) > budget \
                    or (total and used_prev + sum(v for k, v in parts.items() if k in done_parts) + total > budget):
                raise BudgetError("Skipped: it didn't fit in the space left for this request.")
            frac = (down / total) if total else 0
            item.update(status="downloading", downloaded=down, total=total, speed=d.get("speed"),
                        eta=d.get("eta"), progress=min(98, (len(done_parts) + frac) / n * 100))
        elif d["status"] == "finished":
            parts[d.get("filename")] = d.get("total_bytes") or parts.get(d.get("filename"), 0)
            done_parts.add(d.get("filename"))

    def pp(d):
        if d["status"] == "started":
            name = d.get("postprocessor", "")
            item.update(status="merging" if "Merger" in name else "converting", speed=None, eta=None, progress=98)

    def mf(info, *, incomplete=False):
        if info.get("is_live"):
            reasons.append("Live streams can't be downloaded.")
            return "live"
        dur = info.get("duration")
        if MAX_DURATION and dur and dur > MAX_DURATION:
            reasons.append(f"This video is longer than the {MAX_DURATION // 60}-minute limit on the free server.")
            return "long"
        return None

    o = base_opts()
    o.update(outtmpl=str(out / "%(title).80s [%(id)s].%(ext)s"), progress_hooks=[hook], postprocessor_hooks=[pp],
             match_filter=mf, max_filesize=max(budget - used_prev, 1048576), overwrites=True, concurrent_fragment_downloads=2)
    pps = []
    t = sel.type
    if t == "video":
        h = min(sel.height or MAX_HEIGHT, MAX_HEIGHT)
        if sel.format_id:
            o["format"] = f"{sel.format_id}+bestaudio/best" if sel.with_audio else sel.format_id
        else:
            o["format"] = f"bv*[height<={h}]+ba/b[height<={h}]" if sel.with_audio else f"bv*[height<={h}]"
        o["format_sort"] = ["res", "ext:mp4:m4a"] if sel.container == "mp4" else (["res", "ext:webm"] if sel.container == "webm" else ["res"])
        o["merge_output_format"] = sel.container
        if not sel.with_audio:
            pps.append({"key": "FFmpegVideoRemuxer", "preferedformat": sel.container})
    elif t == "audio":
        o["format"] = sel.format_id or "bestaudio/best"
        if sel.codec != "original":
            pp_ = {"key": "FFmpegExtractAudio", "preferredcodec": sel.codec}
            if sel.codec in ("mp3", "m4a", "opus"):
                pp_["preferredquality"] = sel.quality
            pps.append(pp_)
    elif t == "subs":
        if not sel.langs:
            raise JobError("No subtitle language selected.")
        o.update(skip_download=True, writesubtitles=not sel.auto, writeautomaticsub=sel.auto,
                 subtitleslangs=sel.langs, subtitlesformat="srt/vtt/best")
        pps.append({"key": "FFmpegSubtitlesConvertor", "format": sel.fmt, "when": "before_dl"})
    elif t == "thumbnail":
        o.update(skip_download=True, writethumbnail=True)
        pps.append({"key": "FFmpegThumbnailsConvertor", "format": "jpg", "when": "before_dl"})
    elif t == "metadata":
        o.update(skip_download=True, writeinfojson=True, clean_infojson=True)
    elif t == "description":
        o.update(skip_download=True, writedescription=True)
    elif t == "chapters":
        o.update(skip_download=True)
    o["postprocessors"] = pps

    with yt_dlp.YoutubeDL(o) as y:
        info = y.extract_info(item["_url"], download=(t != "chapters"))
        if t == "chapters":
            ch = (info or {}).get("chapters") or []
            if not ch:
                raise JobError("This video has no chapters.")
            (out / f"chapters [{info['id']}].json").write_text(json.dumps(ch, indent=2, ensure_ascii=False))
    if reasons:
        raise JobError(reasons[0])
    files = [p for p in out.rglob("*") if p.is_file() and p.suffix not in (".part", ".ytdl", ".temp")]
    if t == "subs" and not files:
        raise JobError("Those subtitles aren't available for this video.")
    if not files:
        raise BudgetError("Skipped: nothing was produced. It may not fit in the space left for this request, or the format is unavailable.")
    if used_prev + sum(f.stat().st_size for f in files) > budget:
        raise BudgetError("Skipped: the finished file didn't fit in the space left for this request.")
    item.update(status="completed", progress=100, speed=None, eta=None, _files=files)


def finish(job: Job, status: str, error: str | None = None):
    job.status, job.error, job.finished = status, error, time.time()
    job.stage = {"done": "Ready", "failed": "Failed", "cancelled": "Cancelled"}[status]
    if status != "done":
        shutil.rmtree(job.dir, ignore_errors=True)


def run_job(job: Job):
    job.status, job.stage = "running", "Downloading"
    job.dir.mkdir(parents=True, exist_ok=True)
    deadline, budget = time.time() + JOB_TIME_SEC, JOB_BUDGET_MB * 1048576
    for idx, item in enumerate(job.items):
        if job.cancel.is_set():
            break
        used = dir_bytes(job.dir)
        if time.time() > deadline:
            item.update(status="skipped", error="Skipped: this request's time budget ran out.")
            continue
        if budget - used < 2 * 1048576:
            item.update(status="skipped", error="Skipped: no space left for this request.")
            continue
        try:
            run_item(job, item, idx, used, deadline)
        except yt_dlp.utils.DownloadCancelled:
            break
        except BudgetError as e:
            item.update(status="skipped", error=str(e), speed=None, eta=None)
        except JobError as e:
            item.update(status="failed", error=str(e), speed=None, eta=None)
        except yt_dlp.utils.DownloadError as e:
            if job.cancel.is_set():
                break
            item.update(status="failed", error=friendly(e), speed=None, eta=None)
        except Exception:
            log.exception("item failed")
            item.update(status="failed", error="Unexpected processing error.", speed=None, eta=None)
        if item["status"] != "completed":
            shutil.rmtree(job.dir / f"i{idx}", ignore_errors=True)  # drop partial output so it doesn't eat the budget
    if job.cancel.is_set():
        for i in job.items:
            if i["status"] not in ("completed", "failed"):
                i["status"] = "cancelled"
        return finish(job, "cancelled")
    files = [f for i in job.items for f in i.get("_files", [])]
    if not files:
        return finish(job, "failed", next((i["error"] for i in job.items if i.get("error")), "No files were produced."))
    job.status, job.stage = "packaging", "Preparing your file"
    if len(files) == 1:
        final = files[0]
    else:
        final = job.dir / f"orbit-{job.id[:6]}.zip"
        used = set()
        with zipfile.ZipFile(final, "w", zipfile.ZIP_STORED, allowZip64=True) as z:
            for f in files:
                name, n = f.name, 1
                while name in used:
                    n += 1
                    name = f"{f.stem} ({n}){f.suffix}"
                used.add(name)
                z.write(f, name)  # streamed from disk, not held in memory
                f.unlink(missing_ok=True)
        for d in job.dir.glob("i*"):
            shutil.rmtree(d, ignore_errors=True)
    job.files = [{"id": "0", "name": final.name, "size": final.stat().st_size, "path": final}]
    finish(job, "done")
    if any(i["status"] != "completed" for i in job.items):
        job.stage = "Ready (some items not downloaded)"


def worker():
    while True:
        job = QUEUE.get()
        try:
            if job.cancel.is_set():
                finish(job, "cancelled")
            else:
                run_job(job)
        except Exception:
            log.exception("job crashed")
            finish(job, "failed", "Unexpected processing error.")


def janitor():
    while True:
        time.sleep(60)
        now = time.time()
        for jid, j in list(JOBS.items()):
            if j.finished and now - j.finished > RETENTION:
                shutil.rmtree(j.dir, ignore_errors=True)
                JOBS.pop(jid, None)
            elif not j.finished and now - j.created > 3600:
                j.cancel.set()
        for d in WORK.iterdir():
            if d.is_dir() and d.name not in JOBS:
                shutil.rmtree(d, ignore_errors=True)


def dir_mb() -> float:
    return sum(f.stat().st_size for f in WORK.rglob("*") if f.is_file()) / 1048576


# ----------------------------------------------------------------------- app
app = FastAPI(title="Orbit API", docs_url=None, redoc_url=None)
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET", "POST", "DELETE"],
                   allow_headers=["*"], expose_headers=["Content-Disposition", "Content-Length"])


@app.on_event("startup")
def startup():
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True, exist_ok=True)
    threading.Thread(target=worker, daemon=True).start()
    threading.Thread(target=janitor, daemon=True).start()


@app.get("/api/health")
def health():
    return {"ok": True, "yt_dlp": yt_dlp.version.__version__, "ffmpeg": bool(shutil.which("ffmpeg")),
            "deno": bool(shutil.which("deno")), "player_client": _client or "default",
            "limits": {"job_budget_mb": JOB_BUDGET_MB, "job_time_min": JOB_TIME_SEC // 60, "retention_min": RETENTION // 60}}


@app.post("/api/analyze")
async def analyze(req: AnalyzeReq, request: Request):
    limit(request, "analyze", 12, 60)
    try:
        p = parse_url(req.url)
    except ValueError as e:
        raise HTTPException(422, str(e))
    try:
        info = await asyncio.wait_for(asyncio.to_thread(_extract, p["url"], p["kind"] == "playlist"), 140)
    except asyncio.TimeoutError:
        raise HTTPException(504, "YouTube took too long to respond. Please try again.")
    except JobError as e:
        raise HTTPException(503, str(e))
    except yt_dlp.utils.DownloadError as e:
        raise HTTPException(422, friendly(e))
    except Exception:
        log.exception("analyze failed")
        raise HTTPException(500, "Couldn't analyze this link.")
    return summarize_playlist(info, p) if p["kind"] == "playlist" else summarize_video(info)


@app.post("/api/download")
def create_download(req: DownloadReq, request: Request):
    limit(request, "download", 6, 600)
    urls = []
    for u in req.urls:
        try:
            p = parse_url(u)
        except ValueError as e:
            raise HTTPException(422, str(e))
        if p["kind"] != "video":
            raise HTTPException(422, "Select individual videos from the playlist.")
        urls.append(p["url"])
    if sum(1 for j in JOBS.values() if j.status in ("waiting", "running", "packaging")) >= MAX_QUEUE:
        raise HTTPException(503, "The queue is full. Please try again in a few minutes.")
    if dir_mb() > MAX_DISK_MB or shutil.disk_usage(WORK).free < DISK_RESERVE * 2:
        raise HTTPException(503, "Temporary storage is full right now. Please try again shortly.")
    items = []
    titles = req.titles if len(req.titles) == len(urls) else [""] * len(urls)
    for u, ti in zip(urls, titles):
        for s in req.selections:
            items.append({"label": (f"{ti[:70]} — " if ti else "") + (s.label or s.type), "status": "waiting", "progress": 0, "downloaded": None,
                          "total": None, "speed": None, "eta": None, "error": None, "_sel": s, "_url": u})
    if len(items) > 2000:
        raise HTTPException(422, "That is too many files for one request.")
    job = Job(items)
    JOBS[job.id] = job
    QUEUE.put(job)
    return job.snap()


def get_job(job_id: str) -> Job:
    j = JOBS.get(job_id)
    if not j:
        raise HTTPException(404, "This download has expired or doesn't exist.")
    return j


@app.get("/api/jobs/{job_id}")
def job_status(job_id: str):
    return get_job(job_id).snap()


@app.get("/api/jobs/{job_id}/events")
async def job_events(job_id: str, request: Request):
    job = get_job(job_id)

    async def gen():
        last, idle = None, 0
        while not await request.is_disconnected():
            s = job.snap()
            txt = json.dumps(s)
            if txt != last:
                yield f"data: {txt}\n\n"
                last, idle = txt, 0
            else:
                idle += 1
                if idle % 20 == 0:
                    yield ": keep-alive\n\n"
            if s["status"] in ("done", "failed", "cancelled"):
                break
            await asyncio.sleep(0.6)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/api/jobs/{job_id}/files/{file_id}")
def job_file(job_id: str, file_id: str):
    job = get_job(job_id)
    f = next((x for x in job.files if x["id"] == file_id), None)
    if job.status != "done" or not f or not f["path"].exists():
        raise HTTPException(404, "This file is no longer available.")
    return FileResponse(f["path"], filename=f["name"], media_type="application/octet-stream")


@app.delete("/api/jobs/{job_id}")
def job_cancel(job_id: str):
    job = get_job(job_id)
    if job.finished:
        shutil.rmtree(job.dir, ignore_errors=True)
        JOBS.pop(job_id, None)
    else:
        job.cancel.set()
        job.stage = "Cancelling"
    return {"ok": True}
