import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import {spawn} from 'node:child_process';
import {mkdtemp, readdir, stat, rm} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const app = express();
const PORT = Number(process.env.PORT || 10000);
const YTDLP = process.env.YTDLP_PATH || 'yt-dlp';
const MAX_MB = Math.max(20, Number(process.env.MAX_DOWNLOAD_MB || 300));
const MAX_SECONDS = Math.max(60, Number(process.env.MAX_DURATION_SECONDS || 3600));
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'https://lodo.free.je';
const ALLOWED = (process.env.ALLOWED_DOMAINS || 'youtube.com,youtu.be,tiktok.com,facebook.com,fb.watch,instagram.com,x.com,twitter.com,vimeo.com,dailymotion.com').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const PREVIEW_TTL_MS = Math.max(60_000, Number(process.env.PREVIEW_CACHE_TTL_MS || 10 * 60_000));
const previewCache = new Map();
const previewJobs = new Map();

app.disable('x-powered-by');
app.use(helmet({crossOriginResourcePolicy: false}));
app.use(cors({origin: FRONTEND_ORIGIN === '*' ? true : FRONTEND_ORIGIN, methods: ['GET', 'POST'], allowedHeaders: ['Content-Type']}));
app.use(express.json({limit: '32kb'}));
app.use(rateLimit({windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false}));

const QUALITY = {
  best: 'bestvideo+bestaudio/best',
  '1080': 'bestvideo[height<=1080]+bestaudio/best[height<=1080]',
  '720': 'bestvideo[height<=720]+bestaudio/best[height<=720]',
  '480': 'bestvideo[height<=480]+bestaudio/best[height<=480]',
  '360': 'bestvideo[height<=360]+bestaudio/best[height<=360]',
  audio: 'bestaudio/best'
};

function hostAllowed(url) {
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  return ALLOWED.some(domain => host === domain || host.endsWith(`.${domain}`));
}

function validatePayload(body) {
  const url = typeof body?.url === 'string' ? body.url.trim() : '';
  if (!url || url.length > 2048) throw new Error('أدخل رابطًا صالحًا لا يتجاوز 2048 حرفًا.');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('الرابط غير صالح.'); }
  if (!hostAllowed(parsed.href)) throw new Error('هذه المنصة غير مفعّلة في هذه النسخة.');
  return parsed.href;
}

function run(args, timeoutMs = 90000) {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP, args, {stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('انتهت مهلة تحليل الرابط.')); }, timeoutMs);
    child.stdout.on('data', b => { out += b.toString(); if (out.length > 5_000_000) child.kill('SIGKILL'); });
    child.stderr.on('data', b => { err += b.toString(); if (err.length > 1_000_000) err = err.slice(-1_000_000); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => { clearTimeout(timer); if (code === 0) resolve({out, err}); else reject(new Error(err.slice(-800) || `yt-dlp انتهى بالرمز ${code}`)); });
  });
}

function formatInfo(data) {
  const formats = Array.isArray(data.formats) ? data.formats : [];
  const heights = [...new Set(formats.filter(f => f.vcodec && f.vcodec !== 'none' && Number(f.height) > 0).map(f => Number(f.height)).filter(Number.isFinite))].sort((a,b) => b-a);
  return {
    id: data.id || null,
    title: data.title || 'بدون عنوان',
    webpage_url: data.webpage_url || null,
    thumbnail: data.thumbnail || null,
    duration: Number(data.duration) || null,
    duration_string: data.duration_string || null,
    uploader: data.uploader || data.channel || null,
    ext: data.ext || null,
    available_heights: heights,
    formats: formats.filter(f => f.vcodec && f.vcodec !== 'none').map(f => ({height: Number(f.height) || null, ext: f.ext || null, fps: Number(f.fps) || null, has_audio: Boolean(f.acodec && f.acodec !== 'none')})).filter(f => f.height).slice(0, 80)
  };
}

async function getInfo(url) {
  const {out} = await run(['--dump-single-json', '--no-playlist', '--no-warnings', '--skip-download', url], 90000);
  let data; try { data = JSON.parse(out); } catch { throw new Error('تعذر قراءة بيانات المنصة.'); }
  if (data.is_live) throw new Error('البث المباشر غير مدعوم.');
  if (Number(data.duration) > MAX_SECONDS) throw new Error(`المدة تتجاوز الحد ${Math.round(MAX_SECONDS / 60)} دقيقة.`);
  return data;
}

async function createPreview(url) {
  const dir = await mkdtemp(path.join(tmpdir(), 'vidturbo-preview-'));
  try {
    const output = path.join(dir, 'preview.%(ext)s');
    await run(['--no-playlist', '--no-warnings', '--restrict-filenames', '--merge-output-format', 'mp4', '-f', 'bestvideo[height<=360]+bestaudio/best[height<=360]', '-o', output, url], Math.max(120000, Number(process.env.PREVIEW_TIMEOUT_MS || 600000)));
    const names = (await readdir(dir)).filter(n => !n.endsWith('.part') && !n.endsWith('.ytdl'));
    if (!names.length) throw new Error('لم ينتج الخادم ملف معاينة.');
    const file = path.join(dir, names[0]);
    const info = await stat(file);
    if (info.size > 120 * 1024 * 1024) throw new Error('ملف المعاينة أكبر من الحد.');
    return {dir, file, size: info.size, expiresAt: Date.now() + PREVIEW_TTL_MS};
  } catch (e) {
    await rm(dir, {recursive: true, force: true}).catch(() => {});
    throw e;
  }
}

function sendPreviewRange(req, res, entry) {
  const size = entry.size;
  const range = req.headers.range;
  let start = 0, end = size - 1, status = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
    if (!match) {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    if (match[1] === '' && match[2] === '') {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    if (match[1] === '') {
      const suffix = Number(match[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) { res.status(416).set('Content-Range', `bytes */${size}`).end(); return; }
      start = Math.max(0, size - suffix);
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? size - 1 : Number(match[2]);
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size || end < start) {
      res.status(416).set('Content-Range', `bytes */${size}`).end();
      return;
    }
    end = Math.min(end, size - 1);
    status = 206;
  }
  res.status(status);
  const headers = {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': String(end - start + 1),
    'Content-Disposition': 'inline; filename="vidturbo-preview.mp4"',
    'Cache-Control': 'private, max-age=60'
  };
  if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.set(headers);
  const stream = createReadStream(entry.file, {start, end});
  stream.on('error', () => { if (!res.headersSent) res.status(500).end(); });
  stream.pipe(res);
}

setInterval(async () => {
  const now = Date.now();
  for (const [key, entry] of previewCache) {
    if (entry.expiresAt <= now) {
      previewCache.delete(key);
      await rm(entry.dir, {recursive: true, force: true}).catch(() => {});
    }
  }
}, 60_000).unref();

app.get('/api/health', (_req, res) => res.json({ok: true, service: 'VidTurbo downloader backend', ytdlp: YTDLP, max_download_mb: MAX_MB}));

app.post('/api/info', async (req, res) => {
  try {
    const url = validatePayload(req.body);
    const data = await getInfo(url);
    res.json({ok: true, ...formatInfo(data), policy: 'استخدم التنزيل للمحتوى الذي تملكه أو لديك إذن باستخدامه.'});
  } catch (e) { res.status(400).json({ok: false, error: e.message || 'تعذر تحليل الرابط.'}); }
});

app.get('/api/preview', async (req, res) => {
  try {
    const url = validatePayload({url: typeof req.query.url === 'string' ? req.query.url : ''});
    let entry = previewCache.get(url);
    if (!entry || entry.expiresAt <= Date.now()) {
      if (entry) { previewCache.delete(url); await rm(entry.dir, {recursive: true, force: true}).catch(() => {}); }
      let job = previewJobs.get(url);
      if (!job) { job = createPreview(url); previewJobs.set(url, job); }
      try { entry = await job; previewCache.set(url, entry); } finally { previewJobs.delete(url); }
    }
    entry.expiresAt = Date.now() + PREVIEW_TTL_MS;
    sendPreviewRange(req, res, entry);
  } catch (e) {
    if (!res.headersSent) res.status(400).json({ok: false, error: e.message || 'تعذر تجهيز المعاينة.'});
  }
});

app.post('/api/download', async (req, res) => {
  let dir = '';
  try {
    const url = validatePayload(req.body);
    const quality = typeof req.body?.quality === 'string' ? req.body.quality : 'best';
    if (!Object.hasOwn(QUALITY, quality)) throw new Error('الجودة المطلوبة غير مدعومة.');
    const data = await getInfo(url);
    dir = await mkdtemp(path.join(tmpdir(), 'vidturbo-'));
    const output = path.join(dir, 'video.%(ext)s');
    const args = ['--no-playlist', '--no-warnings', '--restrict-filenames', '--merge-output-format', quality === 'audio' ? 'mp3' : 'mp4', '-f', QUALITY[quality], '-o', output, url];
    if (quality === 'audio') args.splice(0, 0, '-x', '--audio-format', 'mp3');
    await run(args, Math.max(120000, Number(process.env.DOWNLOAD_TIMEOUT_MS || 600000)));
    const names = (await readdir(dir)).filter(n => !n.endsWith('.part') && !n.endsWith('.ytdl'));
    if (!names.length) throw new Error('لم ينتج الخادم ملفًا قابلًا للتنزيل.');
    const file = path.join(dir, names[0]);
    const info = await stat(file);
    if (info.size > MAX_MB * 1024 * 1024) throw new Error(`الملف أكبر من الحد ${MAX_MB} MB.`);
    const ext = path.extname(file) || (quality === 'audio' ? '.mp3' : '.mp4');
    const safeTitle = String(data.title || 'vidturbo-video').replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 80) || 'vidturbo-video';
    res.setHeader('Content-Type', quality === 'audio' ? 'audio/mpeg' : 'video/mp4');
    res.setHeader('Content-Length', info.size);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeTitle + ext)}`);
    const stream = createReadStream(file);
    stream.on('close', () => rm(dir, {recursive: true, force: true}).catch(() => {}));
    stream.pipe(res);
  } catch (e) {
    if (dir) await rm(dir, {recursive: true, force: true}).catch(() => {});
    if (!res.headersSent) res.status(400).json({ok: false, error: e.message || 'تعذر تجهيز التنزيل.'});
  }
});

app.use((_req, res) => res.status(404).json({ok: false, error: 'المسار غير موجود.'}));
app.listen(PORT, '0.0.0.0', () => console.log(`VidTurbo backend listening on ${PORT}`));
