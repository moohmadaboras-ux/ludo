import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { extname, join, normalize } from "node:path";

const PORT = Number(process.env.PORT || 3000);
const ROOT = process.cwd();
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".wav": "audio/wav", ".mp3": "audio/mpeg" };

function send(res, status, body, type = "application/json; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
  res.end(body);
}
function json(res, status, value) { send(res, status, JSON.stringify(value)); }
async function bodyJson(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 35 * 1024 * 1024) throw new Error("payload_too_large"); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
async function handleApi(req, res) {
  if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "POST, OPTIONS" }); return res.end(); }
  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });
  let data;
  try { data = await bodyJson(req); } catch (e) { return json(res, e.message === "payload_too_large" ? 413 : 400, { error: e.message }); }
  try {
    if (req.url === "/api/tts") {
      const text = String(data.text || "").trim();
      if (!text || text.length > 8000) return json(res, 400, { error: "text_required_or_too_long" });
      const parts = text.match(/.{1,180}(?:\s|$)/g) || [text];
      const audioParts = [];
      for (let i = 0; i < parts.length; i++) {
        const query = new URLSearchParams({ ie: "UTF-8", client: "tw-ob", q: parts[i], tl: "ar", total: String(parts.length), idx: String(i), textlen: String(parts[i].length) });
        const upstream = await fetch(`https://translate.google.com/translate_tts?${query.toString()}`, { headers: { "User-Agent": "Mozilla/5.0" } });
        if (!upstream.ok) return json(res, upstream.status, { error: "free_tts_unavailable" });
        audioParts.push(Buffer.from(await upstream.arrayBuffer()));
      }
      const audio = Buffer.concat(audioParts);
      return send(res, 200, audio, "audio/mpeg");
    }
    if (req.url === "/api/transcribe") {
      return json(res, 501, { error: "local_transcription_model_required", message: "التفريغ المجاني من الملفات يحتاج تنزيل نموذج محلي على الجهاز. استخدم التفريغ المباشر من الميكروفون بدون تسجيل." });
    }
    return json(res, 404, { error: "not_found" });
  } catch (e) { return json(res, 500, { error: e.message || "upstream_error" }); }
}
async function serve(req, res) {
  const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  if (urlPath.startsWith("/api/")) return handleApi(req, res);
  const relative = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const file = normalize(join(ROOT, relative));
  if (!file.startsWith(ROOT)) return json(res, 403, { error: "forbidden" });
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not_file");
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    return createReadStream(file).on("error", () => { if (!res.headersSent) send(res, 500, "read_error", "text/plain"); }).pipe(res);
  }
  catch { return json(res, 404, { error: "not_found" }); }
}
http.createServer((req, res) => serve(req, res)).listen(PORT, "0.0.0.0", () => console.log(`VidTurbo server listening on ${PORT}`));
