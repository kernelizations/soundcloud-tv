/* Tiny response + request helpers shared by every function.
   Works unchanged on Vercel (pre-parsed req.body) and in server.js. */

export function json(res, status, payload) {
  const text = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Content-Length", Buffer.byteLength(text));
  res.end(text);
}

export function fail(res, message, status = 400) {
  json(res, status, { error: String(message) });
}

export async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return {};
  }
}

export function url(req) {
  return new URL(req.url || "/", "http://localhost");
}

/* Returns false and writes 405 when the method is not allowed. */
export function method(req, res, allowed) {
  if (allowed.includes(req.method)) return true;
  res.setHeader("Allow", allowed.join(", "));
  fail(res, "Method not allowed", 405);
  return false;
}

export function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length) return fwd.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

/* Best-effort in-memory rate limit. Per instance on Vercel, which is
   exactly the level of protection this app needs: stop casual hammering. */
const buckets = new Map();

export function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  bucket.count += 1;
  if (bucket.count > limit) return false;
  if (buckets.size > 5000) buckets.clear();
  return true;
}
