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

// turns raw Supabase/network errors into a plain-English cause (only shown while WISHES_DEBUG=1)
function explain(msg) {
  msg = String(msg || "");
  if (/PGRST205|Could not find the table|42P01|relation .*wishes.* does not exist/i.test(msg)) return "The 'wishes' table does not exist in this Supabase project. Run supabase.sql in Supabase > SQL Editor.";
  if (/Supabase 401|Supabase 403|Invalid API key|JWT/i.test(msg)) return "Supabase rejected the key. Make sure SUPABASE_SERVICE_ROLE_KEY is the SECRET key (sb_secret_...), copied in full, from the same project as SUPABASE_URL.";
  if (/Supabase 404/i.test(msg)) return "Supabase returned 404. Check SUPABASE_URL is exactly https://<project-ref>.supabase.co (and the table exists).";
  if (/Supabase 5\d\d|timeout|paused/i.test(msg)) return "Supabase is not responding. If this is a free project it may be paused: open the Supabase dashboard and restore it.";
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|Invalid URL|Failed to parse URL/i.test(msg)) return "Could not reach Supabase. SUPABASE_URL is wrong or malformed (it must look like https://<project-ref>.supabase.co).";
  return "";
}

function send(res, status, body) {
  res.setHeader("Cache-Control", "no-store");
  res.status(status).json(body);
}

module.exports = async (req, res) => {
  if (!SB_URL || !SB_KEY) {
    const body = { error: "not_configured", message: "The guestbook isn't set up yet." };
    if (DEBUG) body.detail = "Missing env var(s): " + [!SB_URL && "SUPABASE_URL", !SB_KEY && "SUPABASE_SERVICE_ROLE_KEY"].filter(Boolean).join(", ") + ". Add them in Vercel, then REDEPLOY.";
    return send(res, 503, body);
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
    if (DEBUG) {
      body.detail = String(err && err.message ? err.message : err).slice(0, 400);
      body.hint = explain(body.detail);
    }
    return send(res, 500, body);
  }
};