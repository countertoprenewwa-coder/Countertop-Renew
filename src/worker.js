// Countertop Renew site worker.
// Serves the static site, and forwards quote-form requests to Stone Navigator's
// customer intake. The intake URL is a Cloudflare secret named INTAKE_URL, so
// it never appears in the page or in this repo.

import { handleThumbtack } from "./thumbtack.js";

const MAX_BODY = 16 * 1024;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function clean(v, max) {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

export async function handleQuote(request, env, fetchImpl = fetch) {
  if (request.method !== "POST") return json(405, { ok: false, error: "method" });
  if (!env.INTAKE_URL) return json(503, { ok: false, error: "not_configured" });

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json(413, { ok: false, error: "too_large" });
  let data;
  try { data = JSON.parse(raw); } catch { return json(400, { ok: false, error: "invalid" }); }
  if (!data || typeof data !== "object") return json(400, { ok: false, error: "invalid" });

  // Hidden field only bots fill in: pretend success, send nothing.
  if (data.botcheck) return json(200, { ok: true });

  const name = clean(data.name, 120);
  const phone = clean(data.phone, 40);
  const city = clean(data.city, 80);
  const service = clean(data.service, 80);
  const message = String(data.message ?? "").trim().slice(0, 3000);

  if (!name || phone.replace(/\D/g, "").length < 7) {
    return json(400, { ok: false, error: "missing" });
  }

  const notes = [
    "Website quote request",
    service && `Service: ${service}`,
    city && `City: ${city}`,
    message && `Details: ${message}`,
  ].filter(Boolean).join("\n");

  const payload = { name, phone, notes, source: "website-form" };
  if (city) payload.city = city;
  if (city) payload.state = "WA";

  try {
    const r = await fetchImpl(env.INTAKE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!r.ok) return json(502, { ok: false, error: "upstream", status: r.status });
    return json(200, { ok: true });
  } catch {
    return json(502, { ok: false, error: "upstream" });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/quote") return handleQuote(request, env);
    if (url.pathname === "/api/thumbtack") return handleThumbtack(request, env);
    return env.ASSETS.fetch(request);
  },
};
