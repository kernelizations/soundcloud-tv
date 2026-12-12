/* Local development server.

   Vercel serves `public/` statically and maps `api/*.js` to functions; this
   file reproduces both so `npm run dev` behaves like production. */

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const API_DIR = path.join(ROOT, "api");
const PORT = Number(process.env.PORT || 8080);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};

async function sendFile(res, file) {
  const info = await stat(file);
  if (!info.isFile()) throw new Error("not a file");
  const body = await readFile(file);
  res.statusCode = 200;
  res.setHeader("Content-Type", TYPES[path.extname(file)] || "application/octet-stream");
  res.setHeader("Content-Length", body.length);
  res.end(body);
}

async function handler(req, res) {
  const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);

  if (pathname.startsWith("/api/")) {
    const name = pathname.slice(5).replace(/[^a-z0-9-]/gi, "");
    const file = path.join(API_DIR, `${name}.js`);
    try {
      const mod = await import(pathToFileURL(file).href);
      return await mod.default(req, res);
    } catch (err) {
      if (err.code === "ERR_MODULE_NOT_FOUND") {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: "No such endpoint" }));
      }
      console.error(err);
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: "Server error" }));
    }
  }

  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const target = path.join(PUBLIC, rel);
  if (!target.startsWith(PUBLIC)) {
    res.statusCode = 403;
    return res.end("Forbidden");
  }

  for (const candidate of [target, `${target}.html`]) {
    try {
      return await sendFile(res, candidate);
    } catch {
      /* try the next candidate */
    }
  }

  try {
    return await sendFile(res, path.join(PUBLIC, "404.html"));
  } catch {
    res.statusCode = 404;
    res.end("Not found");
  }
}

http.createServer(handler).listen(PORT, () => {
  console.log(`soundcloud-tv → http://localhost:${PORT}`);
});
