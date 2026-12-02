// Thumbtack lead webhook -> Stone Navigator customer intake.
// Thumbtack doesn't sign requests, so each one must carry the shared key:
// a custom header "X-Webhook-Key" or Basic Auth whose password is the key.
// The key is the Cloudflare secret THUMBTACK_KEY; the intake URL is INTAKE_URL.

const MAX_BODY = 64 * 1024;

function reply(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function sameKey(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function presentedKey(request) {
  const header = request.headers.get("x-webhook-key");
  if (header) return header.trim();
  const auth = request.headers.get("authorization") || "";
  if (auth.toLowerCase().startsWith("basic ")) {
    try {
      const decoded = atob(auth.slice(6).trim());
      return decoded.slice(decoded.indexOf(":") + 1);
    } catch { return ""; }
  }
  return "";
}

const str = (v, max = 200) => (v == null ? "" : String(v).trim().slice(0, max));

// Pure: Thumbtack lead JSON -> intake payload, or null when it isn't a lead.
export function toIntake(body) {
  const lead = body && typeof body === "object" ? (body.data && typeof body.data === "object" ? body.data : body) : null;
  if (!lead || !lead.customer) return null;
  const c = lead.customer, req = lead.request || {}, loc = req.location || {};
  const first = str(c.firstName, 60), last = str(c.lastName, 60);
  const name = str(c.displayName || c.name, 120) || [first, last].filter(Boolean).join(" ");
  const id = str(lead.negotiationID || lead.leadID || lead.id, 100);

  const details = Array.isArray(req.details)
    ? req.details.map((d) => d && d.question ? `${str(d.question, 200)}: ${str(d.answer, 500)}` : "").filter(Boolean)
    : [];
  const notes = [
    "Thumbtack lead",
    req.category && req.category.name && `Service: ${str(req.category.name, 120)}`,
    req.description && `Details: ${str(req.description, 2000)}`,
    ...details,
  ].filter(Boolean).join("\n").slice(0, 4900);

  const out = { notes, source: "thumbtack" };
  if (name) out.name = name;
  if (first) out.first_name = first;
  if (last) out.last_name = last;
  if (c.phone) out.phone = str(c.phone, 40);
  if (c.email) out.email = str(c.email, 200);
  if (loc.city) out.city = str(loc.city, 80);
  if (loc.state) out.state = str(loc.state, 40);
  if (loc.zipCode || loc.zip) out.zip = str(loc.zipCode || loc.zip, 20);
  if (id) out.external_id = id;
  return out;
}

export async function handleThumbtack(request, env, fetchImpl = fetch) {
  if (request.method !== "POST") return reply(405, { ok: false });
  if (!env.THUMBTACK_KEY || !env.INTAKE_URL) return reply(503, { ok: false, error: "not_configured" });
  if (!sameKey(presentedKey(request), env.THUMBTACK_KEY)) return reply(401, { ok: false });

  const raw = await request.text();
  if (raw.length > MAX_BODY) return reply(413, { ok: false });
  let body;
  try { body = JSON.parse(raw); } catch { return reply(400, { ok: false, error: "invalid" }); }

  const payload = toIntake(body);
  // Messages, reviews and anything else: acknowledge so Thumbtack doesn't retry.
  if (!payload) return reply(200, { ok: true, skipped: "not_a_lead" });

  try {
    const r = await fetchImpl(env.INTAKE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    // A 4XX from intake (e.g. no phone yet) won't fix itself on retry: acknowledge.
    if (r.status >= 500) return reply(502, { ok: false, error: "upstream" });
    if (!r.ok) {
      console.log(`Thumbtack lead not accepted by intake: HTTP ${r.status}`);
      return reply(200, { ok: true, skipped: "intake_refused" });
    }
    return reply(200, { ok: true });
  } catch {
    return reply(502, { ok: false, error: "upstream" });
  }
}
