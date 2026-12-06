// Vercel serverless function: GET /api/wishes?page=1&limit=4   POST /api/wishes
// Wishes live in a Supabase table called "wishes" (see supabase.sql).
// Environment variables (Vercel -> Settings -> Environment Variables):
//   SUPABASE_URL                 e.g. https://abcdxyz.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    the server-side secret key (never put it in index.html)

const crypto = require("crypto");

// strip stray spaces, line breaks and wrapping quotes that often sneak in when pasting into Vercel
const tidy = (v) => String(v || "").trim().replace(/^["']+|["']+$/g, "").trim();
const SB_URL = tidy(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL).replace(/\/(rest\/v1)?\/?$/, "");
const SB_KEY = tidy(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY);
const DEBUG = process.env.WISHES_DEBUG === "1"; // temporary: shows the real error in the response

const COOLDOWN_SECONDS = 20; // one submission per visitor every 20 s (anti-spam)
const MAX_NAME = 60;
const MAX_MSG = 600;

const headers = (extra) => {
  const h = { apikey: SB_KEY, "Content-Type": "application/json", ...extra };
  if (SB_KEY.startsWith("eyJ")) h.Authorization = "Bearer " + SB_KEY; // legacy JWT-style keys only
  return h;
};

async function listWishes(page, limit) {
  const offset = (page - 1) * limit;
  const r = await fetch(
    `${SB_URL}/rest/v1/wishes?select=id,name,msg,created_at&order=created_at.desc,id.desc&limit=${limit}&offset=${offset}`,
    { headers: headers({ Prefer: "count=exact" }) }
  );
  if (!r.ok && r.status !== 416) throw new Error("Supabase " + r.status + " " + (await r.text()));
  const total = parseInt((r.headers.get("content-range") || "").split("/")[1], 10) || 0;
  const rows = r.ok ? await r.json() : [];
  return { rows, total };
}

const clean = (v, max, keepNewlines) => {
  let s = typeof v === "string" ? v : "";
  s = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ""); // control chars
  s = keepNewlines ? s.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n") : s.replace(/\s+/g, " ");
  return s.trim().slice(0, max);
};

function send(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}

module.exports = async (req, res) => {
  if (!SB_URL || !SB_KEY) {
    return send(res, 503, { error: "not_configured", message: "The guestbook isn't set up yet." });
  }

  try {
    if (req.method === "GET") {
      const limit = Math.min(10, Math.max(1, parseInt(req.query.limit, 10) || 4));
      let page = Math.max(1, parseInt(req.query.page, 10) || 1);
      let { rows, total } = await listWishes(page, limit);
      const pages = Math.max(1, Math.ceil(total / limit));
      if (page > pages) { page = pages; ({ rows } = await listWishes(page, limit)); }
      const wishes = rows.map((w) => ({ id: w.id, name: w.name, msg: w.msg, at: w.created_at }));
      return send(res, 200, { wishes, total, page, pages, limit });
    }

    if (req.method === "POST") {
      let body = req.body;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
      body = body || {};

      if (body.website) return send(res, 200, { ok: true }); // honeypot: bots fill this, silently ignore

      const name = clean(body.name, MAX_NAME, false);
      const msg = clean(body.msg, MAX_MSG, true);
      if (!name || !msg) return send(res, 400, { error: "invalid", message: "Please add your name and a message." });
      if (/(https?:\/\/|www\.)/i.test(name + " " + msg)) {
        return send(res, 400, { error: "links", message: "Please leave out web links, just your warm wishes ♡" });
      }

      // simple rate limit: has this visitor (hashed IP) posted in the last few seconds?
      const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
      const ipHash = crypto.createHash("sha256").update(ip).digest("hex").slice(0, 24);
      const since = new Date(Date.now() - COOLDOWN_SECONDS * 1000).toISOString();
      const rl = await fetch(
        `${SB_URL}/rest/v1/wishes?select=id&ip_hash=eq.${ipHash}&created_at=gte.${encodeURIComponent(since)}&limit=1`,
        { headers: headers() }
      );
      if (!rl.ok) throw new Error("Supabase " + rl.status + " " + (await rl.text()));
      if ((await rl.json()).length) {
        return send(res, 429, { error: "slow_down", message: "Please wait a few seconds before sending another message." });
      }

      const ins = await fetch(`${SB_URL}/rest/v1/wishes`, {
        method: "POST",
        headers: headers({ Prefer: "return=minimal" }),
        body: JSON.stringify({ name, msg, ip_hash: ipHash }),
      });
      if (!ins.ok) throw new Error("Supabase " + ins.status + " " + (await ins.text()));
      return send(res, 201, { ok: true });
    }

    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "method_not_allowed" });
  } catch (err) {
    console.error("wishes api error:", err);
    const body = { error: "server", message: "Something went wrong. Please try again." };
    if (DEBUG) body.detail = String(err && err.message ? err.message : err).slice(0, 400);
    return send(res, 500, body);
  }
};