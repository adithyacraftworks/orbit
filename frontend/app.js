'use strict';
const API = (window.ORBIT_API || '').replace(/\/$/, '');
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const bytes = n => !n ? '' : n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
const dur = s => { if (!s) return ''; const h = s / 3600 | 0, m = (s % 3600) / 60 | 0, x = s % 60 | 0; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };

/* ---------------- space background ---------------- */
(function space() {
  const cv = $('#space'), ctx = cv.getContext('2d'), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W, H, stars = [], rocks = [], shoot = [], gal, t0 = 0;
  const COLORS = ['#ffffff', '#cfe3ff', '#ffe9c7', '#d9c9ff', '#aef0ff'];
  function size() {
    const d = Math.min(devicePixelRatio || 1, 1.5);
    W = innerWidth; H = innerHeight; cv.width = W * d; cv.height = H * d; ctx.setTransform(d, 0, 0, d, 0, 0);
    stars = Array.from({ length: Math.min(420, W * H / 4200 | 0) }, () => ({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 1.3 + .2, p: Math.random() * 6.28, s: Math.random() * 1.6 + .4, c: COLORS[Math.random() * 5 | 0] }));
    gal = document.createElement('canvas'); gal.width = W; gal.height = H; const g = gal.getContext('2d');
    [[.2, .3, 260, 120, '120,90,255'], [.78, .72, 300, 110, '70,150,255'], [.55, .15, 180, 70, '255,150,200']].forEach(([x, y, rx, ry, c]) => {
      g.save(); g.translate(W * x, H * y); g.rotate(-.5); g.scale(1, ry / rx); const gr = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      gr.addColorStop(0, `rgba(${c},.16)`); gr.addColorStop(1, `rgba(${c},0)`); g.fillStyle = gr; g.beginPath(); g.arc(0, 0, rx, 0, 6.28); g.fill(); g.restore();
    });
  }
  function rock() {
    const r = Math.random() * 9 + 3, sp = Math.random() * 60 + 40;
    rocks.push({ x: W * (.3 + Math.random() * .9) + 40, y: -30, vx: -sp, vy: sp * .6, r, a: 0, w: (Math.random() - .5) * 2, pts: Array.from({ length: 8 }, (_, i) => [Math.cos(i * .785) * r * (.7 + Math.random() * .5), Math.sin(i * .785) * r * (.7 + Math.random() * .5)]) });
  }
  function frame(t) {
    const dt = Math.min((t - t0) / 1000, .05); t0 = t; ctx.clearRect(0, 0, W, H); ctx.drawImage(gal, 0, 0);
    for (const s of stars) { const a = still ? .7 : .45 + .45 * Math.sin(t / 1000 * s.s + s.p); ctx.globalAlpha = a; ctx.fillStyle = s.c; ctx.fillRect(s.x, s.y, s.r, s.r); }
    ctx.globalAlpha = 1;
    if (!still) {
      if (Math.random() < dt * .35 && rocks.length < 5) rock();
      if (Math.random() < dt * .18) shoot.push({ x: Math.random() * W, y: Math.random() * H * .4, vx: -500, vy: 300, l: 1 });
      rocks = rocks.filter(o => o.x > -60 && o.y < H + 60);
      for (const o of rocks) {
        o.x += o.vx * dt; o.y += o.vy * dt; o.a += o.w * dt;
        const tr = ctx.createLinearGradient(o.x, o.y, o.x - o.vx * .9, o.y - o.vy * .9); tr.addColorStop(0, 'rgba(255,176,103,.5)'); tr.addColorStop(1, 'rgba(255,176,103,0)');
        ctx.strokeStyle = tr; ctx.lineWidth = o.r * .8; ctx.beginPath(); ctx.moveTo(o.x, o.y); ctx.lineTo(o.x - o.vx * .9, o.y - o.vy * .9); ctx.stroke();
        ctx.save(); ctx.translate(o.x, o.y); ctx.rotate(o.a); ctx.shadowColor = '#ffb067'; ctx.shadowBlur = 14; ctx.fillStyle = '#3a2a24'; ctx.strokeStyle = '#ffb067'; ctx.lineWidth = 1;
        ctx.beginPath(); o.pts.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.restore();
      }
      shoot = shoot.filter(s => s.l > 0);
      for (const s of shoot) { s.x += s.vx * dt; s.y += s.vy * dt; s.l -= dt * 1.4; ctx.strokeStyle = `rgba(200,230,255,${s.l})`; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x + 90, s.y - 54); ctx.stroke(); }
    }
    if (!still && !document.hidden) requestAnimationFrame(frame);
  }
  size(); addEventListener('resize', () => { size(); if (still) frame(0); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !still) { t0 = performance.now(); requestAnimationFrame(frame); } });
  requestAnimationFrame(frame);
})();

/* ---------------- toasts ---------------- */
function toast(msg, kind = '', ms = 4500) {
  const el = document.createElement('div'); el.className = 'toast ' + kind; el.setAttribute('role', 'status');
  el.innerHTML = `<span>${msg}</span>`; $('#toasts').append(el);
  if (ms) setTimeout(() => el.remove(), ms); return el;
}

/* ---------------- engine wake-up ---------------- */
const engine = { ok: false, waking: null, toast: null, limits: null };
function setEngine(on, txt) { $('#engine .dot').classList.toggle('on', on); $('#engineTxt').textContent = txt; }
async function wake() {
  if (engine.ok) return;
  if (engine.waking) return engine.waking;
  const local = /^(localhost|127\.)/.test(location.hostname);
  if (!API || (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(API) && !local)) {
    setEngine(false, 'Not configured');
    if (!engine.cfgToast) engine.cfgToast = toast(`This site isn’t pointed at an API yet (API address is “${esc(API || 'empty')}”). Set <b>API_URL</b> on the Render static site to your API’s https address, then redeploy the site.`, 'err', 0);
    throw new Error('The site has no API address configured.');
  }
  engine.waking = (async () => {
    setEngine(false, 'Waking up…');
    let tries = 0, why = '';
    const t = setTimeout(() => { engine.toast = toast('<span class="spin"></span> Waking up the download engine… this can take about a minute.', 'warn', 0); }, 1200);
    for (let i = 0; i < 40; i++) {
      try {
        const r = await fetch(API + '/api/health', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
        if (r.ok) { const j = await r.json().catch(() => ({})); if (j.ok) { engine.ok = true; engine.limits = j.limits; break; } why = 'The address answered, but it isn’t the Orbit API.'; }
        else if (r.status === 404) { why = `“${esc(API)}” answered “not found”. The API address looks wrong.`; }
        else why = `The API answered with error ${r.status}${r.status >= 500 ? ' (it may still be starting, or its build failed; check the Render logs)' : ''}.`;
      } catch (e) {
        why = e.name === 'TimeoutError' ? 'No answer yet; the server may still be waking.' : `The browser couldn’t reach ${esc(API)}. If the API is running, this is almost always a CORS setting: on the API service set <b>ALLOWED_ORIGINS</b> to exactly <b>${esc(location.origin)}</b> (no trailing slash) and redeploy.`;
      }
      if (++tries === 4 && engine.toast) { engine.toast.remove(); engine.toast = toast(`<span class="spin"></span> Still can’t reach the download engine. ${why} Still retrying…`, 'warn', 0); }
      await sleep(3000);
    }
    clearTimeout(t); engine.toast?.remove(); engine.waking = null;
    if (engine.ok) { setEngine(true, 'Engine ready'); if (tries) toast('The download engine is ready.', 'ok'); engine.toast = null; }
    else { engine.toast = null; setEngine(false, 'Engine unreachable'); toast(`The download engine isn’t responding. ${why} Reload the page after fixing it.`, 'err', 0); }
  })();
  return engine.waking;
}
async function api(path, opts = {}) {
  let err;
  for (let a = 0; a < 5; a++) {
    await wake();
    try {
      const r = await fetch(API + path, { ...opts, headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(opts.timeout || 100000) });
      if ([502, 503, 504].includes(r.status) && !(await r.clone().json().catch(() => ({}))).detail) { engine.ok = false; setEngine(false, 'Asleep'); await sleep(2500); continue; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const d = j.detail; const e = new Error(typeof d === 'string' ? d : 'The request was rejected. Check your selection and try again.'); e.status = r.status; throw e; }
      return j;
    } catch (e) { if (e.status) throw e; err = e; engine.ok = false; await sleep(2500); }
  }
  throw new Error('Network error. Check your connection and try again.');
}
wake().catch(() => { }); // background health check on page open

/* ---------------- environment ---------------- */
function idb() { return new Promise((res, rej) => { const r = indexedDB.open('orbit', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
async function kv(op, k, v) { try { const db = await idb(); return await new Promise((res, rej) => { const st = db.transaction('kv', op === 'get' ? 'readonly' : 'readwrite').objectStore('kv'); const q = op === 'get' ? st.get(k) : st.put(v, k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); } catch { return undefined; } }
let dirHandle = null;
(function env() {
  const ua = navigator.userAgent, p = navigator.userAgentData?.platform || navigator.platform || '';
  const os = /iPhone|iPad|iPod/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Win/i.test(p + ua) ? 'Windows' : /Mac/i.test(p + ua) ? 'macOS' : /Linux|X11/.test(p + ua) ? 'Linux' : 'your device';
  const canPick = 'showDirectoryPicker' in window && !/Android|iPhone|iPad/.test(ua);
  const tip = { iOS: 'Files save through Safari’s download manager; check Files → Downloads.', Android: 'Files save to your phone’s Downloads folder.' }[os] || (canPick ? 'Your browser can save straight into a folder you choose.' : 'Your browser doesn’t allow choosing a folder, so files go to its normal download location.');
  $('#osNote').textContent = `Detected ${os}. ${tip} A website can never see or use folder paths on its own server as if they were yours.`;
  if (!canPick) $('#pickDir').disabled = true;
  $('#pickDir').onclick = async () => {
    try { dirHandle = await showDirectoryPicker({ mode: 'readwrite' }); kv('set', 'dir', dirHandle); $('#dirName').textContent = 'Saving to: ' + dirHandle.name; toast('Folder selected: ' + esc(dirHandle.name), 'ok'); }
    catch (e) { if (e.name !== 'AbortError') toast('Couldn’t open that folder. Using the browser default.', 'warn'); }
  };
})();

const dirReady = (async () => {
  if (!('showDirectoryPicker' in window)) return; const h = await kv('get', 'dir'); if (!h) return;
  try { if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') { dirHandle = h; $('#dirName').textContent = 'Saving to: ' + h.name; } else $('#dirName').textContent = `Folder “${h.name}” needs permission again. Press Choose folder; until then files use your browser’s default.`; } catch { }
})();

/* ---------------- state ---------------- */
let data = null, sel = new Map(), busy = false, tabId = 'video';
const store = { get: k => { try { return sessionStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { sessionStorage.setItem(k, v) } catch { } } };
const urlEl = $('#url');
urlEl.value = store.get('url') || '';
const showErr = m => { const e = $('#urlErr'); e.textContent = m || ''; e.classList.toggle('hide', !m); };
$('#paste').onclick = async () => { try { urlEl.value = (await navigator.clipboard.readText()).trim(); showErr(''); } catch { toast('Your browser blocked clipboard access. Paste with Ctrl+V or long-press instead.', 'warn'); } };
$('#clear').onclick = () => { urlEl.value = ''; showErr(''); data = null; sel.clear(); ['#result', '#summary'].forEach(s => $(s).classList.add('hide')); urlEl.focus(); };
urlEl.addEventListener('keydown', e => e.key === 'Enter' && $('#analyze').click());
document.querySelectorAll('[data-dlg]').forEach(a => a.onclick = e => { e.preventDefault(); $('#' + a.dataset.dlg).showModal(); });

const YT = /^(https?:\/\/)?((www|m|music)\.)?(youtube\.com|youtu\.be)\/|^@\S+$/i;
$('#analyze').onclick = async () => {
  if (busy) return; const u = urlEl.value.trim(); showErr('');
  if (!u) return showErr('Paste a YouTube link first.');
  if (!YT.test(u)) return showErr('That isn’t a YouTube link. Paste a video, short, playlist or channel link, or an @channel name.');
  busy = true; $('#analyze').disabled = true; $('#analyze').innerHTML = '<span class="spin"></span> Analyzing'; $('#skeleton').classList.remove('hide');
  ['#result', '#summary'].forEach(s => $(s).classList.add('hide')); store.set('url', u);
  try { data = await api('/api/analyze', { method: 'POST', body: JSON.stringify({ url: u }), timeout: 160000 }); sel.clear(); tabId = data.kind === 'playlist' ? 'video' : 'video'; render(); toast('Video analyzed successfully.', 'ok'); }
  catch (e) { showErr(e.message); toast(esc(e.message), 'err', 7000); }
  finally { busy = false; $('#analyze').disabled = false; $('#analyze').textContent = 'Analyze'; $('#skeleton').classList.add('hide'); }
};

/* ---------------- rendering ---------------- */
const fmtDate = d => d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : '';
function render() {
  const r = $('#result'); r.classList.remove('hide');
  const head = data.kind === 'video' ? `<div class="vid"><img src="${esc(data.thumbnail)}" alt="" referrerpolicy="no-referrer"><div>
      <h3>${esc(data.title)}</h3><div class="meta">${esc(data.channel)} · ${dur(data.duration)}${data.upload_date ? ' · ' + fmtDate(data.upload_date) : ''}</div>
      <div class="desc" id="desc">${esc(data.description)}</div><button class="btn sm" id="more" style="margin-top:8px">Show more</button></div></div>`
    : `<h3>${esc(data.title)}</h3><div class="meta">${esc(data.channel || '')} · ${data.entries.length} ${data.is_channel ? 'items on this channel tab' : 'videos'}</div>${data.is_channel ? `<div class="row" style="margin-top:10px">${[['videos','Videos'],['shorts','Shorts'],['streams','Live']].map(([t,n])=>`<button class="btn sm chtab" data-u="https://www.youtube.com/${esc(data.base)}/${t}" ${data.tab===t?'disabled':''}>${n}</button>`).join('')}</div>` : ''}
      <div class="row" style="margin-top:10px"><button class="btn sm" id="selAll">Select all</button><button class="btn sm" id="selNone">Deselect all</button><span class="meta">Select as many as you like.</span></div>
      <div class="pl">${data.entries.map(e => `<label><input type="checkbox" class="pe" value="${esc(e.url)}"><img src="${esc(e.thumbnail)}" alt="" loading="lazy" referrerpolicy="no-referrer"><span>${esc(e.title)}<br><span class="meta">${dur(e.duration)}</span></span></label>`).join('')}</div>`;
  const lim = data.limits, tabs = data.kind === 'video' ? ['video', 'audio', 'subs', 'extras'] : ['video', 'audio', 'extras'];
  r.innerHTML = `${head}<div class="tabs" role="tablist">${tabs.map(t => `<button class="tab" role="tab" data-t="${t}" aria-selected="${t === tabId}">${{ video: 'Video', audio: 'Audio', subs: 'Subtitles', extras: 'Extras' }[t]}</button>`).join('')}</div><div id="tabBody"></div>
    <p class="note">Pick as much as you like. Each request on this free server can use about ${lim.job_budget_mb} MB and ${lim.job_time_min} minutes. If that runs out, Orbit saves everything it finished and tells you what was skipped.</p>`;
  $('#more') && ($('#more').onclick = e => { const o = $('#desc').classList.toggle('open'); e.target.textContent = o ? 'Show less' : 'Show more'; });
  r.querySelectorAll('.tab').forEach(b => b.onclick = () => { tabId = b.dataset.t; r.querySelectorAll('.tab').forEach(x => x.setAttribute('aria-selected', x === b)); body(); });
  if ($('#selAll')) { $('#selAll').onclick = () => { document.querySelectorAll('.pe').forEach(c => c.checked = true); summary(); }; $('#selNone').onclick = () => { document.querySelectorAll('.pe').forEach(c => c.checked = false); summary(); }; r.querySelectorAll('.pe').forEach(c => c.onchange = summary); }
  r.querySelectorAll('.chtab').forEach(b => b.onclick = () => { urlEl.value = b.dataset.u; $('#analyze').click(); });
  body(); summary();
}
const opt = (key, title, sub, checked, extra = '') => `<label class="card"><input type="checkbox" data-k="${esc(key)}" ${checked ? 'checked' : ''}><b>${title}</b>${extra}<span>${sub}</span></label>`;
const flt = { fps: '', codec: '' }, ctl = { container: 'mp4', audio: true, subfmt: 'srt', q: '' };
function body() {
  const b = $('#tabBody'); let h = '';
  if (tabId === 'video') {
    if (data.kind === 'video') {
      const fps = [...new Set(data.videos.map(v => v.fps).filter(Boolean))], cod = [...new Set(data.videos.map(v => v.vcodec))];
      h += `<div class="ctl"><label>Container <select id="cont">${['mp4', 'mkv', 'webm'].map(c => `<option ${ctl.container === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label><input type="checkbox" id="wa" ${ctl.audio ? 'checked' : ''}> Include audio (merged with FFmpeg)</label>
        <label>FPS <select id="ffps"><option value="">any</option>${fps.map(f => `<option ${flt.fps == f ? 'selected' : ''}>${f}</option>`).join('')}</select></label>
        <label>Codec <select id="fcod"><option value="">any</option>${cod.map(f => `<option ${flt.codec == f ? 'selected' : ''}>${f}</option>`).join('')}</select></label></div>
        <p class="note" style="margin:0 0 12px">Video is never re-encoded. Changing the container repackages the existing stream, which is fast but not possible for every codec.</p>
        <div class="grid">${opt('v:best', 'Best available', `up to ${data.limits.max_height}p, picked automatically`, sel.has('v:best'))}
        ${data.videos.filter(v => (!flt.fps || v.fps == flt.fps) && (!flt.codec || v.vcodec == flt.codec)).map(v => opt('v:' + v.id, v.height + 'p' + (v.fps > 30 ? v.fps : ''), `${v.ext} · ${v.vcodec}${v.size ? ' · ' + bytes(v.size) : ''} · id ${esc(v.id)}`, sel.has('v:' + v.id), v.has_audio ? '<span class="tag">has audio</span>' : '')).join('')}</div>`;
    } else {
      h += `<div class="ctl"><label>Container <select id="cont">${['mp4', 'mkv', 'webm'].map(c => `<option ${ctl.container === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label><label><input type="checkbox" id="wa" ${ctl.audio ? 'checked' : ''}> Include audio</label></div>
      <p class="note" style="margin:0 0 12px">Playlist videos differ, so each pick means “best match at or below that height”.</p><div class="grid">${[0, 2160, 1440, 1080, 720, 480, 360].map(x => opt('h:' + x, x ? x + 'p' : 'Best available', 'closest match per video', sel.has('h:' + x))).join('')}</div>`;
    }
  } else if (tabId === 'audio') {
    h += `<p class="note" style="margin:0 0 12px">“Original” keeps YouTube’s audio untouched. Converting to WAV or FLAC makes bigger files but cannot improve a lossy source.</p><div class="grid">`;
    if (data.kind === 'video') h += data.audios.map(a => opt('ao:' + a.id, 'Original ' + (a.acodec || a.ext), `${a.ext}${a.abr ? ' · ' + Math.round(a.abr) + ' kbps' : ''}${a.size ? ' · ' + bytes(a.size) : ''}`, sel.has('ao:' + a.id))).join('');
    else h += opt('ao:', 'Best original audio', 'untouched', sel.has('ao:'));
    h += [['mp3', '0', 'MP3 highest (VBR)'], ['mp3', '320', 'MP3 320 kbps'], ['mp3', '192', 'MP3 192 kbps'], ['mp3', '128', 'MP3 128 kbps'], ['m4a', '192', 'M4A 192 kbps'], ['opus', '128', 'Opus 128 kbps'], ['wav', '0', 'WAV'], ['flac', '0', 'FLAC']].map(([c, q, n]) => opt(`ac:${c}:${q}`, n, 'converted with FFmpeg', sel.has(`ac:${c}:${q}`))).join('') + '</div>';
  } else if (tabId === 'subs') {
    const L = (arr, p) => arr.filter(l => !ctl.q || (l.name + l.code).toLowerCase().includes(ctl.q)).map(l => opt(`${p}:${l.code}`, esc(l.name), l.code, sel.has(`${p}:${l.code}`))).join('');
    if (!data.subtitles.length && !data.captions.length) h = '<p class="meta">This video has no subtitles or captions.</p>';
    else h = `<div class="ctl"><label>Format <select id="sf">${['srt', 'vtt', 'ass'].map(c => `<option ${ctl.subfmt === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label><label>Filter <input type="text" id="sq" value="${esc(ctl.q)}" placeholder="e.g. tamil"></label></div>
      ${data.subtitles.length ? `<h3 style="font-size:15px;margin:10px 0">Uploaded subtitles</h3><div class="grid">${L(data.subtitles, 'sm')}</div>` : ''}
      ${data.captions.length ? `<h3 style="font-size:15px;margin:16px 0 10px">Automatic captions</h3><div class="grid">${L(data.captions, 'sa')}</div>` : ''}`;
  } else {
    const x = data.kind === 'video' ? data.extras : { thumbnail: true, description: true, chapters: 1, metadata: true };
    h = '<div class="grid">' + [['thumbnail', 'Thumbnail (JPG)'], ['description', 'Description (text)'], ['chapters', 'Chapters (JSON)'], ['metadata', 'Full metadata (JSON)']].filter(([k]) => x[k]).map(([k, n]) => opt('x:' + k, n, k === 'chapters' && data.kind === 'video' ? x.chapters + ' chapters' : '', sel.has('x:' + k))).join('') + '</div>';
  }
  b.innerHTML = h;
  b.querySelectorAll('input[data-k]').forEach(c => c.onchange = () => { c.checked ? sel.set(c.dataset.k, 1) : sel.delete(c.dataset.k); summary(); });
  const on = (id, fn) => $(id) && ($(id).onchange = fn);
  on('#cont', e => { ctl.container = e.target.value; summary(); }); on('#wa', e => { ctl.audio = e.target.checked; summary(); });
  on('#ffps', e => { flt.fps = e.target.value; body(); }); on('#fcod', e => { flt.codec = e.target.value; body(); }); on('#sf', e => { ctl.subfmt = e.target.value; summary(); });
  $('#sq') && ($('#sq').oninput = e => { ctl.q = e.target.value.toLowerCase(); const p = e.target.selectionStart; body(); const n = $('#sq'); n.focus(); n.setSelectionRange(p, p); });
}

/* ---------------- selection -> payload ---------------- */
const SUBNAME = c => [...(data.subtitles || []), ...(data.captions || [])].find(l => l.code === c)?.name || c;
function build() {
  const out = [], vids = data.kind === 'video' ? data.videos : [], subs = { sm: [], sa: [] };
  for (const k of sel.keys()) {
    const [p, a, b] = k.split(':');
    if (p === 'v') { const v = vids.find(x => x.id === a); out.push({ type: 'video', ...(a === 'best' ? {} : { format_id: a }), container: ctl.container, with_audio: ctl.audio || !!v?.has_audio, label: a === 'best' ? `Best video · ${ctl.container}` : `${v.height}p ${ctl.container}` }); est(out, v?.size); }
    else if (p === 'h') out.push({ type: 'video', ...(+a ? { height: +a } : {}), container: ctl.container, with_audio: ctl.audio, label: (+a ? a + 'p' : 'Best') + ' ' + ctl.container });
    else if (p === 'ao') out.push({ type: 'audio', codec: 'original', ...(a ? { format_id: a } : {}), label: 'Original audio' });
    else if (p === 'ac') out.push({ type: 'audio', codec: a, quality: b, label: `${a.toUpperCase()}${b !== '0' ? ' ' + b + 'k' : ''}` });
    else if (p === 'sm' || p === 'sa') subs[p].push(a);
    else if (p === 'x') out.push({ type: a, label: { thumbnail: 'Thumbnail', description: 'Description', chapters: 'Chapters', metadata: 'Metadata JSON' }[a] });
  }
  if (subs.sm.length) out.push({ type: 'subs', langs: subs.sm, fmt: ctl.subfmt, label: `Subtitles (${subs.sm.map(SUBNAME).join(', ')}) ${ctl.subfmt}` });
  if (subs.sa.length) out.push({ type: 'subs', auto: true, langs: subs.sa, fmt: ctl.subfmt, label: `Auto captions (${subs.sa.map(SUBNAME).join(', ')}) ${ctl.subfmt}` });
  return out;
}
const est = (o, s) => { if (s) o[o.length - 1]._size = s; };
function summary() {
  const box = $('#summary'); const items = build(), urls = data.kind === 'playlist' ? [...document.querySelectorAll('.pe:checked')].map(c => c.value) : [data.id && `https://www.youtube.com/watch?v=${data.id}`], titles = data.kind === 'playlist' ? urls.map(u => data.entries.find(e => e.url === u)?.title || '') : [];
  if (!items.length) return box.classList.add('hide'); box.classList.remove('hide');
  const total = items.reduce((s, i) => s + (i._size || 0), 0) * (data.kind === 'playlist' ? urls.length : 1);
  box.innerHTML = `<div class="step"><h2>Your selected downloads</h2></div><div class="sum"><ul>${items.map((i, n) => `<li><span>☑ ${esc(i.label)}</span><button class="x" data-n="${n}" aria-label="Remove ${esc(i.label)}">×</button></li>`).join('')}</ul></div>
    <p class="note">${items.length} item${items.length > 1 ? 's' : ''}${data.kind === 'playlist' ? ` × ${urls.length} video${urls.length === 1 ? '' : 's'}` : ''}${total ? ' · video size ≈ ' + bytes(total) : ''}.${total > 700e6 ? ' That may be more than one request can hold, so Orbit will download as much as fits and list what was skipped.' : ''} ${items.length > 1 || urls.length > 1 ? 'Multiple files arrive as one ZIP.' : ''}</p>
    <div class="row" style="margin-top:12px"><button class="btn go" id="dl">DOWNLOAD SELECTED</button><button class="btn" id="none">Deselect all</button></div>`;
  box.querySelectorAll('.x').forEach(x => x.onclick = () => removeItem(items[+x.dataset.n]));
  $('#none').onclick = () => { sel.clear(); document.querySelectorAll('.pe').forEach(c => c.checked = false); body(); summary(); };
  $('#dl').onclick = () => start(items.map(({ _size, ...r }) => r), urls, titles);
}
function removeItem(it) {
  for (const k of [...sel.keys()]) { const [p, a, b] = k.split(':'); const hit = (it.type === 'subs' ? (p === (it.auto ? 'sa' : 'sm') && it.langs.includes(a)) : (it.type === 'video' && p === 'v' && (a === 'best' ? !it.format_id : a === it.format_id)) || (it.type === 'video' && p === 'h' && (+a || undefined) === it.height) || (it.type === 'audio' && ((p === 'ao' && it.codec === 'original') || (p === 'ac' && a === it.codec && b === it.quality))) || (p === 'x' && a === it.type)); if (hit) sel.delete(k); }
  body(); summary();
}

/* ---------------- jobs (persisted: survive refresh / reopen) ---------------- */
const jobs = new Map(), KEY = 'orbit.jobs.v1', DONE = ['done', 'failed', 'cancelled'];
let lastPersist = 0;
function persist(force) {
  if (!force && Date.now() - lastPersist < 3000) return; lastPersist = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify([...jobs.values()].slice(-25).map(j => ({ id: j.id, payload: j.payload, saved: j.saved, end: j.end, gone: j.gone, last: j.last })))); } catch { }
}
async function start(selections, urls, titles = []) {
  if (!urls.length || !urls[0]) return toast('Select at least one playlist video.', 'warn');
  if ([...jobs.values()].some(j => j.dup === JSON.stringify({ selections, urls, titles }) && !j.end)) return toast('That exact download is already running.', 'warn');
  $('#dl').disabled = true;
  try {
    const payload = { urls, selections, titles }, s = await api('/api/download', { method: 'POST', body: JSON.stringify(payload) });
    const j = mk(s.id, payload); j.last = s; paint(j, s); watch(j); persist(true);
    toast('Download started. You can refresh or reopen this page; Orbit will pick it back up.', 'ok', 6000); $('#jobsBox').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { toast(esc(e.message), 'err', 7000); } finally { $('#dl') && ($('#dl').disabled = false); }
}
function mk(id, payload, o = {}) {
  const j = { id, payload, dup: JSON.stringify(payload), end: !!o.end, saved: !!o.saved, gone: !!o.gone, last: o.last };
  jobs.set(id, j); const el = document.createElement('div'); el.className = 'job'; $('#jobs').prepend(el); j.el = el; $('#jobsBox').classList.remove('hide'); return j;
}
function watch(j) {
  if (j.es) j.es.close(); clearInterval(j.poll);
  const es = new EventSource(`${API}/api/jobs/${j.id}/events`); j.es = es;
  es.onmessage = m => update(j, JSON.parse(m.data));
  es.onerror = () => { /* EventSource retries by itself; polling below covers gaps */ };
  j.poll = setInterval(async () => { // also keeps the free server awake
    if (j.end) return clearInterval(j.poll);
    try { const r = await fetch(`${API}/api/jobs/${j.id}`); if (r.ok) update(j, await r.json()); else if (r.status === 404) lost(j); } catch { }
  }, 10000);
}
function lost(j) {
  if (j.end) return; j.end = true; j.es?.close(); clearInterval(j.poll);
  const s = { ...(j.last || { items: [], progress: 0 }), status: 'failed', stage: 'Lost', error: 'The server restarted or this download expired, so it was lost. Press Retry to start it again.' };
  j.last = s; paint(j, s); persist(true);
}
function update(j, s) {
  if (j.end && !s._resume) return; j.last = s; paint(j, s);
  if (DONE.includes(s.status)) { j.end = true; j.es?.close(); clearInterval(j.poll); persist(true); onDone(j, s); } else persist();
}
async function onDone(j, s) {
  if (s.status === 'failed') return toast('Download failed: ' + esc(s.error || ''), 'err', 8000);
  if (s.status === 'cancelled') return;
  if (j.saved) return;
  const sm = s.summary || {}, miss = s.items.filter(i => i.status !== 'completed');
  if (miss.length) toast(`<b>Downloaded ${sm.completed} of ${sm.total}.</b> Not downloaded: ${miss.map(i => esc(i.label)).join('; ')}. See your downloads list for reasons.`, 'warn', 20000);
  else toast('Your download is complete!', 'ok');
  j.saved = true; persist(true); // set first so a second tab or event can't save it twice
  if (!(await saveFile(j, s.files[0]))) { j.saved = false; persist(true); }
}
const STAT = { skipped: 'Skipped', waiting: 'Waiting', analyzing: 'Analyzing', downloading: 'Downloading', merging: 'Merging', converting: 'Converting', packaging: 'Packaging', completed: 'Done', failed: 'Failed', cancelled: 'Cancelled', running: 'Downloading', done: 'Completed' };
function paint(j, s) {
  if (!s || !s.items) { j.el.innerHTML = '<span class="spin"></span> Reconnecting to this download…'; return; }
  const f = s.files?.[0], live = !DONE.includes(s.status), done = s.status === 'done', partial = done && s.summary?.completed < s.summary?.total;
  j.el.className = 'job ' + s.status;
  j.el.innerHTML = `<div class="row" style="justify-content:space-between"><b>${f ? esc(f.name) : esc(s.stage)}${s.status === 'waiting' && s.queue_position ? ` (position ${s.queue_position})` : ''}</b><span class="meta">${STAT[s.status] || s.status} · ${Math.floor(s.progress)}%</span></div>
    <div class="bar"><i style="width:${s.progress}%"></i></div>
    ${s.items.map(i => `<div class="itm"><span>${i.status === 'completed' ? '✔' : ['failed', 'skipped', 'cancelled'].includes(i.status) ? '✖' : '•'} ${esc(i.label)}${i.error ? ' — ' + esc(i.error) : ''}</span><span>${STAT[i.status] || i.status}${i.status === 'downloading' ? ` ${Math.floor(i.progress)}%${i.total ? ' · ' + bytes(i.downloaded) + '/' + bytes(i.total) : ''}${i.speed ? ' · ' + bytes(i.speed) + '/s' : ''}${i.eta ? ' · ' + i.eta + 's left' : ''}` : ''}</span></div>`).join('')}
    ${s.error && s.status === 'failed' ? `<p class="note" style="color:var(--bad)">${esc(s.error)}</p>` : ''}
    ${partial ? `<p class="note" style="color:var(--ember)">Saved ${s.summary.completed} of ${s.summary.total}. Items marked ✖ were not downloaded; you can select them again in a new request.</p>` : ''}
    ${done && j.gone ? '<p class="note">Saved to your device earlier. The server copy has been deleted.</p>' : ''}
    <div class="row" style="margin-top:8px">
      ${live ? '<button class="btn sm" data-a="stop">Stop &amp; delete</button>' : ''}
      ${done && !j.gone ? `<button class="btn sm" data-a="save">Save again</button><button class="btn sm" data-a="del">Delete from server</button><span class="meta">${bytes(f?.size)} · kept about ${Math.ceil((s.expires_in || 0) / 60)} more min</span>` : ''}
      ${['failed', 'cancelled'].includes(s.status) ? '<button class="btn sm" data-a="retry">Retry</button>' : ''}
      ${!live && (j.gone || s.status !== 'done') ? '<button class="btn sm" data-a="rm">Remove</button>' : ''}</div>`;
  j.el.querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    const a = b.dataset.a;
    if (a === 'stop' && confirm('Stop this download and delete everything for it?')) { await purge(j); toast('Stopped. Everything for this download was deleted.', 'warn'); }
    else if (a === 'del' && confirm('Delete this file from the server? Copies already saved to your device are not affected.')) await purge(j);
    else if (a === 'rm') await purge(j);
    else if (a === 'save') saveFile(j, f);
    else if (a === 'retry') { await purge(j); start(j.payload.selections, j.payload.urls, j.payload.titles); }
  });
}
async function purge(j) {
  j.end = true; j.es?.close(); clearInterval(j.poll); j.el.remove(); jobs.delete(j.id); persist(true);
  if (!j.gone) await fetch(`${API}/api/jobs/${j.id}`, { method: 'DELETE' }).catch(() => { });
}
async function saveFile(j, f) {
  const url = `${API}/api/jobs/${j.id}/files/${f.id}`;
  try {
    if (dirHandle && (await dirHandle.queryPermission({ mode: 'readwrite' })) === 'granted') {
      const r = await fetch(url); if (!r.ok) throw 0;
      const fh = await dirHandle.getFileHandle(f.name, { create: true }), w = await fh.createWritable(); await r.body.pipeTo(w); toast(`Saved ${esc(f.name)} to ${esc(dirHandle.name)}.`, 'ok');
    } else { const a = document.createElement('a'); a.href = url; a.download = f.name; document.body.append(a); a.click(); a.remove(); }
    return true;
  } catch { toast('Couldn’t save the file. Press “Save again”; it stays on the server for a few minutes.', 'err', 7000); return false; }
}
$('#clearHist').onclick = () => { for (const j of [...jobs.values()]) if (DONE.includes(j.last?.status)) purge(j); };

/* On every page load: bring back jobs from before a refresh, resume them, and save any that finished while away. */
(async function restore() {
  let list = []; try { list = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { }
  if (!list.length) return; await dirReady; let resumed = 0;
  for (const o of list) {
    const j = mk(o.id, o.payload, o); paint(j, o.last);
    (async () => {
      try {
        const s = await api('/api/jobs/' + j.id);
        if (!DONE.includes(s.status)) { j.end = false; update(j, { ...s, _resume: 1 }); watch(j); if (!resumed++) toast('Welcome back. Your unfinished downloads are continuing.', 'ok', 6000); }
        else if (s.status === 'done' && !j.saved) { toast('A download finished while you were away. Saving it now. If nothing appears, press “Save again”.', 'ok', 8000); j.end = false; update(j, { ...s, _resume: 1 }); }
        else { j.last = s; paint(j, s); persist(true); }
      } catch (e) {
        if (e.status === 404) { if (o.last?.status === 'done' && o.saved) { j.gone = true; j.end = true; paint(j, o.last); persist(true); } else if (!DONE.includes(o.last?.status)) { j.end = false; lost(j); } else if (o.last?.status === 'done') { j.gone = true; j.end = true; paint(j, { ...o.last }); toast('A finished download expired before it could be saved. Press Retry on its card.', 'warn', 8000); j.last = { ...o.last, status: 'failed', error: 'The file expired before it was saved. Press Retry.' }; j.gone = false; paint(j, j.last); persist(true); } else { j.end = true; paint(j, o.last); } }
      }
    })();
  }
})();
