/* Room storage.

   Two drivers, picked from the environment:
     - Upstash Redis REST (Vercel KV / Marketplace), when a URL + token exist.
     - A process-local Map otherwise, which is all local development needs.

   Commands are kept in a Redis LIST so they are never lost to a
   read-modify-write race between the phone and the TV. */

const REST_URL =
  process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
const REST_TOKEN =
  process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";

export const durable = Boolean(REST_URL && REST_TOKEN);

const mem = new Map();

async function redis(...command) {
  const res = await fetch(REST_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REST_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`store ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Error(body.error);
  return body.result;
}

function memEntry(key) {
  const hit = mem.get(key);
  if (!hit) return null;
  if (hit.exp && hit.exp < Date.now()) {
    mem.delete(key);
    return null;
  }
  return hit;
}

export const kv = {
  async get(key) {
    if (durable) {
      const raw = await redis("GET", key);
      return raw ? JSON.parse(raw) : null;
    }
    const hit = memEntry(key);
    return hit ? hit.value : null;
  },

  async set(key, value, ttl) {
    if (durable) {
      const args = ["SET", key, JSON.stringify(value)];
      if (ttl) args.push("EX", ttl);
      await redis(...args);
      return;
    }
    mem.set(key, { value, exp: ttl ? Date.now() + ttl * 1000 : 0 });
  },

  async incr(key, ttl = 0) {
    if (durable) {
      const next = Number(await redis("INCR", key));
      if (next === 1 && ttl) await redis("EXPIRE", key, ttl);
      return next;
    }
    const hit = memEntry(key);
    const next = Number(hit ? hit.value : 0) + 1;
    mem.set(key, { value: next, exp: hit ? hit.exp : 0 });
    return next;
  },

  async push(key, value, keep = 60, ttl = 0) {
    if (durable) {
      await redis("RPUSH", key, JSON.stringify(value));
      await redis("LTRIM", key, -keep, -1);
      if (ttl) await redis("EXPIRE", key, ttl);
      return;
    }
    const hit = memEntry(key);
    const list = hit ? hit.value : [];
    list.push(value);
    while (list.length > keep) list.shift();
    mem.set(key, { value: list, exp: ttl ? Date.now() + ttl * 1000 : 0 });
  },

  async list(key) {
    if (durable) {
      const raw = await redis("LRANGE", key, 0, -1);
      return (raw || []).map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      }).filter(Boolean);
    }
    const hit = memEntry(key);
    return hit ? hit.value.slice() : [];
  },

  async expire(key, ttl) {
    if (durable) {
      await redis("EXPIRE", key, ttl);
      return;
    }
    const hit = memEntry(key);
    if (hit) hit.exp = Date.now() + ttl * 1000;
  },
};
