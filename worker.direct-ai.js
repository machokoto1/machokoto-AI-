import { DurableObject } from "cloudflare:workers";

/**
 * Machokoto AI Worker — DIRECT AI ONLY
 *
 * WhatsApp message processing is DISABLED. Inbound WhatsApp payloads are
 * rejected with 501 and never reach Gemini, the dedup layer, or the Graph API.
 * The WhatsApp secrets stay bound and untouched so the integration can be
 * switched back on later without recreating them.
 *
 * Endpoints:
 *   GET  /            -> health check JSON
 *   GET  /?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
 *                     -> WhatsApp webhook verification (kept; not message processing)
 *   POST /            -> { "message": "...", "media": [...], "documents": [...], "memory": "..." }
 *                     -> { "reply": "...", "mediaProcessed": n }
 *   POST /            -> WhatsApp payload      ->  501 (disabled)
 *
 * Bindings:
 *   GEMINI_API_KEY_2         (secret)   - used for Gemini
 *   GEMINI_API_KEY           (secret, optional) - takes precedence if present
 *   WHATSAPP_VERIFY_TOKEN    (secret)   - only used by the GET handshake
 *   RATE_LIMITER             (durable object namespace -> RateLimiter)  [required]
 *   ALLOWED_ORIGIN           (plain, optional) - CORS origin, defaults to the GitHub Pages app
 *   RATE_LIMIT_MAX           (plain, optional) - requests per window, default 30
 *   RATE_LIMIT_WINDOW_MS     (plain, optional) - window length, default 60000
 *   MAX_MESSAGE_CHARS        (plain, optional) - max prompt length, default 4000
 *   MAX_MEDIA_BYTES          (fixed) - max image/video payload, 8 MB total
 *   MAX_DOCUMENT_BYTES       (fixed) - max text document payload, 512 KB total
 *   MAX_MEMORY_CHARS         (fixed) - max saved memory, 1,500 characters
 *   GEMINI_MAX_ATTEMPTS      (plain, optional) - total tries, default 3
 *   GEMINI_RETRY_BASE_MS     (plain, optional) - backoff base, default 250
 *   GEMINI_MAX_OUTPUT_TOKENS (plain, optional) - reply length cap, default 1024
 */

const GEMINI_MODEL ="gemini-3.5-flash-lite";
const GEMINI_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/" + GEMINI_MODEL + ":generateContent";

/** Transient upstream statuses worth retrying. */
const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

/** Hard ceilings so a retry can never turn into a long stall. */
const MAX_RETRY_WAIT_MS = 3000;
const MAX_TOTAL_RETRY_MS = 6000;

/** Reject oversized request bodies before parsing them. */
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENTS = 4;
const MAX_DOCUMENT_BYTES = 512 * 1024;
const MAX_DOCUMENT_CHARS = 200000;
const MAX_MEMORY_CHARS = 1500;
const SUPPORTED_MEDIA_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp",
  "video/mp4", "video/webm", "video/quicktime", "video/mpeg",
  "video/3gpp", "video/x-msvideo", "video/x-flv", "video/x-ms-wmv",
]);
const SUPPORTED_DOCUMENT_TYPES = new Set([
  "text/plain", "text/markdown", "text/csv", "application/json",
  "text/xml", "application/xml", "text/yaml", "application/yaml",
  "application/x-yaml",
]);

/**
 * Cap on generated tokens. Without this a single request can produce a very
 * long (and expensive) reply. 1024 tokens is roughly 700-800 words.
 */
const MAX_OUTPUT_TOKENS_DEFAULT = 1024;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class GeminiError extends Error {
  constructor(message, options) {
    const opts = options || {};
    super(message);
    this.name = "GeminiError";
    this.retryable = opts.retryable === true;
    this.status = opts.status || 0;
    this.retryAfterMs = opts.retryAfterMs || 0;
  }
}

function corsHeaders(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "https://machokoto1.github.io",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  };
}

function json(env, data, status, extraHeaders) {
  return Response.json(data, {
    status: status || 200,
    headers: Object.assign({}, corsHeaders(env), extraHeaders || {}),
  });
}

/** Resolve the Gemini key from either binding name. */
function geminiKey(env) {
  return env.GEMINI_API_KEY || env.GEMINI_API_KEY_2 || null;
}

/**
 * Rate-limit key. CF-Connecting-IP is set by Cloudflare's edge and overwrites
 * anything the client sent, so it cannot be spoofed. X-Forwarded-For is
 * deliberately not used: a client can put any value in it.
 */
function clientIp(request) {
  return request.headers.get("CF-Connecting-IP") || "unknown";
}

/* ------------------------------------------------------------------ *
 * Durable Object: per-IP rate limiting
 * ------------------------------------------------------------------ */

export class RateLimiter extends DurableObject {
  async hit(limit, windowMs) {
    const now = Date.now();
    let startedNewWindow = false;

    const result = await this.ctx.storage.transaction(async (txn) => {
      let window = await txn.get("window");

      if (!window || now - window.start >= windowMs) {
        window = { start: now, count: 0 };
        startedNewWindow = true;
      }

      window.count += 1;
      await txn.put("window", window);

      return {
        allowed: window.count <= limit,
        remaining: Math.max(0, limit - window.count),
        resetAt: window.start + windowMs,
      };
    });

    // Once per window, not per request: each setAlarm() is a billed row write.
    if (startedNewWindow) {
      try {
        await this.ctx.storage.setAlarm(result.resetAt);
      } catch (err) {
        console.error("Failed to schedule rate-limit cleanup alarm", err.message);
      }
    }

    return result;
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

/** Fails CLOSED: if the limiter cannot be consulted, the request is refused. */
async function checkRateLimit(env, ip) {
  const limit = Number(env.RATE_LIMIT_MAX) || 30;
  const windowMs = Number(env.RATE_LIMIT_WINDOW_MS) || 60000;

  if (!env.RATE_LIMITER) {
    console.error("Rate limiter unavailable: RATE_LIMITER binding not configured");
    return { allowed: false, unavailable: true };
  }

  try {
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(ip));
    return await stub.hit(limit, windowMs);
  } catch (err) {
    console.error("Rate limiter unavailable, refusing request", err.message);
    return { allowed: false, unavailable: true };
  }
}

/* ------------------------------------------------------------------ *
 * Gemini
 * ------------------------------------------------------------------ */

function validateMedia(media) {
  if (media === undefined) return { parts: [], totalBytes: 0 };
  if (!Array.isArray(media) || media.length > MAX_ATTACHMENTS) {
    return { error: "Attach no more than " + MAX_ATTACHMENTS + " files" };
  }

  let totalBytes = 0;
  const parts = [];
  for (const file of media) {
    if (!file || typeof file.mimeType !== "string" || !SUPPORTED_MEDIA_TYPES.has(file.mimeType)) {
      return {
        error: file && typeof file.mimeType === "string" && file.mimeType.startsWith("video/")
          ? "Unsupported video format"
          : "Unsupported or invalid media file",
      };
    }
    if (typeof file.data !== "string") {
      return { error: "Unsupported or invalid media file" };
    }
    const padding = file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0;
    const size = file.data.length * 3 / 4 - padding;
    if (size > MAX_MEDIA_BYTES - totalBytes) {
      return { error: "Attached media exceeds the 8 MB total limit", tooLarge: true };
    }
    if (file.data.length === 0 || file.data.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(file.data)) {
      return { error: "Invalid media encoding" };
    }

    totalBytes += size;
    parts.push({ inlineData: { mimeType: file.mimeType, data: file.data } });
  }
  return { parts, totalBytes };
}

function validateDocuments(documents) {
  if (documents === undefined) return { parts: [], totalBytes: 0 };
  if (!Array.isArray(documents) || documents.length > MAX_ATTACHMENTS) {
    return { error: "Attach no more than " + MAX_ATTACHMENTS + " files" };
  }

  let totalBytes = 0;
  const parts = [];
  for (const document of documents) {
    if (!document || !SUPPORTED_DOCUMENT_TYPES.has(document.mimeType) ||
        typeof document.text !== "string" || typeof document.name !== "string" ||
        document.name.length > 200) {
      return { error: "Unsupported or invalid text document" };
    }
    if (document.text.length > MAX_DOCUMENT_CHARS) {
      return { error: "Text document exceeds the 200,000 character limit", tooLarge: true };
    }

    totalBytes += new TextEncoder().encode(document.text).byteLength;
    if (totalBytes > MAX_DOCUMENT_BYTES) {
      return { error: "Text documents exceed the 512 KB total limit", tooLarge: true };
    }
    const name = document.name.replace(/[\u0000-\u001f\u007f]/g, "_");
    parts.push({ text: "\n\nAttached document: " + name + "\n" + document.text });
  }
  return { parts, totalBytes };
}

async function askGeminiOnce(env, message, mediaParts) {
  const key = geminiKey(env);
  if (!key) throw new GeminiError("Gemini API key is missing", { retryable: false });

  const maxOutputTokens = Math.max(
    1,
    Number(env.GEMINI_MAX_OUTPUT_TOKENS) || MAX_OUTPUT_TOKENS_DEFAULT
  );

  let res;
  try {
    res = await fetch(GEMINI_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: message }, ...mediaParts] }],
        generationConfig: { maxOutputTokens: maxOutputTokens },
      }),
    });
  } catch (err) {
    throw new GeminiError("Gemini network error: " + err.message, { retryable: true });
  }

  const raw = await res.text();

  if (!res.ok) {
    const retryAfter = Number(res.headers.get("Retry-After")) || 0;
    let detail = "Gemini API error (" + res.status + ")";
    try {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.error && parsed.error.message) detail = parsed.error.message;
    } catch {
      /* keep the generic message */
    }
    throw new GeminiError(detail, {
      retryable: RETRYABLE_STATUS.has(res.status),
      status: res.status,
      retryAfterMs: retryAfter > 0 ? Math.min(retryAfter * 1000, MAX_RETRY_WAIT_MS) : 0,
    });
  }

  if (!raw) throw new GeminiError("Gemini returned an empty response", { retryable: true });

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new GeminiError("Gemini returned a non-JSON response", { retryable: true });
  }

  const parts =
    (data.candidates && data.candidates[0] && data.candidates[0].content &&
      data.candidates[0].content.parts) || [];
  const reply = parts.map((p) => p.text || "").join("");
  return reply || "No response from AI.";
}

/** Retry wrapper. No side effects, so retrying can never duplicate anything. */
async function askGemini(env, message, mediaParts) {
  const maxAttempts = Math.max(1, Number(env.GEMINI_MAX_ATTEMPTS) || 3);
  const baseMs = Math.max(50, Number(env.GEMINI_RETRY_BASE_MS) || 250);

  let lastError;
  let waitedMs = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await askGeminiOnce(env, message, mediaParts);
    } catch (err) {
      lastError = err;
      const retryable = err instanceof GeminiError ? err.retryable : false;

      if (!retryable || attempt === maxAttempts) break;

      const backoff = Math.min(baseMs * 2 ** (attempt - 1), MAX_RETRY_WAIT_MS);
      const jitter = Math.floor(Math.random() * 100);
      let wait = Math.max(backoff + jitter, err.retryAfterMs || 0);
      wait = Math.min(wait, MAX_RETRY_WAIT_MS);

      if (waitedMs + wait > MAX_TOTAL_RETRY_MS) {
        console.warn("Gemini retry budget exhausted after " + waitedMs + "ms");
        break;
      }

      console.warn(
        "Gemini attempt " + attempt + "/" + maxAttempts + " failed (" + err.message +
        "); retrying in " + wait + "ms"
      );
      await sleep(wait);
      waitedMs += wait;
    }
  }

  throw lastError;
}

/* ------------------------------------------------------------------ *
 * Worker entrypoint
 * ------------------------------------------------------------------ */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    // --- GET: health check, plus the WhatsApp verification handshake ---
    if (request.method === "GET") {
      const mode = url.searchParams.get("hub.mode");
      const token = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge");

      if (mode || token || challenge) {
        if (mode === "subscribe" && token && token === env.WHATSAPP_VERIFY_TOKEN) {
          return new Response(challenge || "", {
            status: 200,
            headers: { "Content-Type": "text/plain" },
          });
        }
        return new Response("Forbidden", { status: 403 });
      }

      return json(env, { status: "Machokoto AI API is running!" });
    }

    if (request.method !== "POST") {
      return json(env, { error: "Method not allowed" }, 405);
    }

    // --- Body size guard, before reading or parsing ---
    const declaredLength = Number(request.headers.get("Content-Length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      return json(env, { error: "Request body too large" }, 413);
    }

    const rawBytes = new Uint8Array(await request.arrayBuffer());
    if (rawBytes.byteLength > MAX_BODY_BYTES) {
      return json(env, { error: "Request body too large" }, 413);
    }

    let body;
    try {
      body = JSON.parse(new TextDecoder().decode(rawBytes));
    } catch {
      return json(env, { error: "Invalid JSON body" }, 400);
    }

    // --- WhatsApp message processing is disabled ---
    if (body && (body.object === "whatsapp_business_account" || Array.isArray(body.entry))) {
      console.warn("Rejected WhatsApp payload: message processing is disabled");
      return json(env, { error: "WhatsApp message processing is disabled" }, 501);
    }

    // --- Direct AI ---
    const message = body && typeof body.message === "string" ? body.message : "";
    const memory = body && body.memory !== undefined ? body.memory : "";
    if (typeof memory !== "string" || memory.length > MAX_MEMORY_CHARS) {
      return json(env, { error: "Saved memory must be text no longer than 1,500 characters" }, 400);
    }
    const media = validateMedia(body && body.media);
    if (media.error) {
      return json(env, { error: media.error }, media.tooLarge ? 413 : 400);
    }
    const documents = validateDocuments(body && body.documents);
    if (documents.error) {
      return json(env, { error: documents.error }, documents.tooLarge ? 413 : 400);
    }
    if (media.parts.length + documents.parts.length > MAX_ATTACHMENTS) {
      return json(env, { error: "Attach no more than " + MAX_ATTACHMENTS + " files" }, 400);
    }
    if (!message && !media.parts.length && !documents.parts.length) {
      return json(env, { error: "Message is empty" }, 400);
    }

    const maxChars = Number(env.MAX_MESSAGE_CHARS) || 4000;
    if (message.length > maxChars) {
      return json(env, { error: "Message too long (max " + maxChars + " characters)" }, 413);
    }

    const ip = clientIp(request);
    const limit = await checkRateLimit(env, ip);

    if (!limit.allowed) {
      if (limit.unavailable) {
        return json(env, { error: "Rate limiter unavailable" }, 503);
      }
      const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
      return json(env, { error: "Too many requests" }, 429, {
        "Retry-After": String(retryAfter),
      });
    }

    try {
      let prompt = message;
      if (!prompt) {
        prompt = media.parts.length
          ? "Describe the attached image or video."
          : "Analyze the attached text document.";
      }
      if (memory) prompt = "Saved user memory:\n" + memory + "\n\n" + prompt;
      const reply = await askGemini(env, prompt, [...media.parts, ...documents.parts]);
      return json(env, { reply, mediaProcessed: media.parts.length });
    } catch (err) {
      // Log the detail; never return it to the caller.
      console.error("Gemini request failed:", err.message);
      const status = err.message === "Gemini API key is missing" ? 500 : 502;
      return json(env, { error: "AI request failed" }, status);
    }
  },
};

