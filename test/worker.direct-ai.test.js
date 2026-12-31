/**
 * Tests for worker.direct-ai.js
 *
 * Run with:  npm install && npm test        (requires Node 20+)
 *
 * The RATE_LIMITER Durable Object namespace is replaced with an in-memory fake
 * and outbound fetch() to Gemini is stubbed, so the whole request flow runs
 * without network access or a Cloudflare account.
 */

import { describe, it, expect, afterEach, vi } from "vitest";
import { DurableObject } from "cloudflare:workers";
import worker, { RateLimiter } from "../worker.direct-ai.js";

const VERIFY_TOKEN = "test-verify";

/* ------------------------------------------------------------------ *
 * Harness
 * ------------------------------------------------------------------ */

function makeEnv(overrides = {}) {
  return {
    GEMINI_API_KEY_2: "test-key",
    WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN,
    RATE_LIMITER: {
      idFromName: (name) => name,
      get: () => ({
        hit: async () => ({ allowed: true, remaining: 5, resetAt: Date.now() + 60_000 }),
      }),
    },
    ...overrides,
  };
}

const ctx = { waitUntil: () => {} };

const geminiOk = () =>
  new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: "hi from gemini" }] } }] }),
    { status: 200 }
  );

/** Stubs fetch and records every Gemini request body. */
function stubGemini(impl) {
  const state = { calls: 0, bodies: [] };

  vi.stubGlobal("fetch", async (input, init) => {
    const url = String(input);
    if (!url.includes("generativelanguage.googleapis.com")) {
      throw new Error(`unexpected fetch: ${url}`);
    }
    state.calls += 1;
    if (init && init.body) {
      try {
        state.bodies.push(JSON.parse(init.body));
      } catch {
        state.bodies.push(null);
      }
    }
    return impl ? impl(state.calls) : geminiOk();
  });

  return state;
}

function post(body, headers = {}) {
  return new Request("https://worker.example.com/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": "203.0.113.9",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ *
 * 1-2. Health and the direct AI path
 * ------------------------------------------------------------------ */

describe("health and direct AI", () => {
  it("1. GET / returns 200 with a health payload", async () => {
    const res = await worker.fetch(new Request("https://worker.example.com/"), makeEnv(), ctx);

    expect(res.status).toBe(200);
    expect((await res.json()).status).toMatch(/running/);
  });

  it("2. POST {message} returns 200 with a reply", async () => {
    stubGemini();

    const res = await worker.fetch(post({ message: "hi" }), makeEnv(), ctx);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reply: "hi from gemini", mediaProcessed: 0 });
  });

  it("2a. forwards an attached photo to Gemini", async () => {
    const state = stubGemini();
    const res = await worker.fetch(
      post({ message: "What is in this picture?", media: [{ mimeType: "image/png", data: "aGVsbG8=" }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mediaProcessed: 1 });
    expect(state.bodies[0].contents[0].parts[1]).toEqual({
      inlineData: { mimeType: "image/png", data: "aGVsbG8=" },
    });
  });

  it("2a. allows a media-only prompt", async () => {
    const state = stubGemini();
    const res = await worker.fetch(
      post({ media: [{ mimeType: "video/mp4", data: "aGVsbG8=" }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(200);
    expect(state.bodies[0].contents[0].parts[0].text).toMatch(/Describe the attached/);
  });

  it("2d. forwards supported text documents and saved memory to Gemini", async () => {
    const state = stubGemini();
    const res = await worker.fetch(
      post({
        message: "Summarize this",
        memory: "I prefer concise answers.",
        documents: [{ name: "notes.txt", mimeType: "text/plain", text: "Meeting notes" }],
      }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(200);
    expect(state.bodies[0].contents[0].parts).toEqual([
      { text: "Saved user memory:\nI prefer concise answers.\n\nSummarize this" },
      { text: "\n\nAttached document: notes.txt\nMeeting notes" },
    ]);
  });

  it("2b. sends a maxOutputTokens limit to Gemini", async () => {
    const state = stubGemini();

    await worker.fetch(post({ message: "hi" }), makeEnv(), ctx);

    expect(state.bodies[0].generationConfig.maxOutputTokens).toBe(1024);
  });

  it("2c. honours a GEMINI_MAX_OUTPUT_TOKENS override", async () => {
    const state = stubGemini();

    await worker.fetch(post({ message: "hi" }), makeEnv({ GEMINI_MAX_OUTPUT_TOKENS: "256" }), ctx);

    expect(state.bodies[0].generationConfig.maxOutputTokens).toBe(256);
  });
});

/* ------------------------------------------------------------------ *
 * 3-4. Input validation
 * ------------------------------------------------------------------ */

describe("input validation", () => {
  it("3. POST {} returns 400", async () => {
    stubGemini();

    const res = await worker.fetch(post({}), makeEnv(), ctx);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Message is empty" });
  });

  it("4. a message over MAX_MESSAGE_CHARS returns 413", async () => {
    stubGemini();

    const res = await worker.fetch(post({ message: "x".repeat(4001) }), makeEnv(), ctx);

    expect(res.status).toBe(413);
  });

  it("4a. rejects unsupported media types", async () => {
    const state = stubGemini();
    const res = await worker.fetch(
      post({ message: "inspect this", media: [{ mimeType: "text/plain", data: "aGVsbG8=" }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(400);
    expect(state.calls).toBe(0);
  });

  it("4b. rejects unsupported document types before calling Gemini", async () => {
    const state = stubGemini();
    const res = await worker.fetch(
      post({ documents: [{ name: "scan.pdf", mimeType: "application/pdf", text: "content" }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unsupported or invalid text document" });
    expect(state.calls).toBe(0);
  });

  it("4c. rejects unsupported video MIME types with a clear error", async () => {
    const state = stubGemini();
    const res = await worker.fetch(
      post({ media: [{ mimeType: "video/x-matroska", data: "aGVsbG8=" }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Unsupported video format" });
    expect(state.calls).toBe(0);
  });

  it("4d. enforces a combined attachment count and document size limit", async () => {
    const state = stubGemini();
    const tooMany = await worker.fetch(
      post({
        media: Array.from({ length: 4 }, () => ({ mimeType: "image/png", data: "aGVsbG8=" })),
        documents: [{ name: "notes.txt", mimeType: "text/plain", text: "notes" }],
      }),
      makeEnv(),
      ctx
    );
    const tooLarge = await worker.fetch(
      post({ documents: [{ name: "notes.txt", mimeType: "text/plain", text: "x".repeat(200001) }] }),
      makeEnv(),
      ctx
    );

    expect(tooMany.status).toBe(400);
    expect(tooLarge.status).toBe(413);
    expect(state.calls).toBe(0);
  });

  it("4e. rejects media larger than the 8 MB decoded limit", async () => {
    const state = stubGemini();
    const data = Buffer.alloc(8 * 1024 * 1024 + 1).toString("base64");
    const res = await worker.fetch(
      post({ media: [{ mimeType: "image/png", data }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Attached media exceeds the 8 MB total limit" });
    expect(state.calls).toBe(0);
  });

  it("8. an oversized request body returns 413", async () => {
    stubGemini();

    const res = await worker.fetch(post({ message: "y".repeat(20_000) }), makeEnv(), ctx);

    expect(res.status).toBe(413);
  });
});

/* ------------------------------------------------------------------ *
 * 5-6. Rate limiting (fail closed)
 * ------------------------------------------------------------------ */

describe("rate limiting", () => {
  it("uses Durable Object RPC and persists the per-window count", async () => {
    const rows = new Map();
    const state = {
      storage: {
        transaction: (callback) =>
          callback({
            get: async (key) => rows.get(key),
            put: async (key, value) => rows.set(key, value),
          }),
        setAlarm: vi.fn(),
        deleteAll: vi.fn(),
      },
    };
    const limiter = new RateLimiter(state, {});

    expect(limiter).toBeInstanceOf(DurableObject);
    expect(await limiter.hit(1, 60_000)).toMatchObject({ allowed: true, remaining: 0 });
    expect(await limiter.hit(1, 60_000)).toMatchObject({ allowed: false, remaining: 0 });
    expect(state.storage.setAlarm).toHaveBeenCalledTimes(1);
  });

  it("5. fails closed with 503 when RATE_LIMITER is missing", async () => {
    const state = stubGemini();

    const res = await worker.fetch(post({ message: "hi" }), makeEnv({ RATE_LIMITER: undefined }), ctx);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Rate limiter unavailable" });
    expect(state.calls).toBe(0);
  });

  it("5b. fails closed with 503 when the limiter throws", async () => {
    const state = stubGemini();
    const env = makeEnv({
      RATE_LIMITER: {
        idFromName: (name) => name,
        get: () => ({
          hit: async () => {
            throw new Error("Durable Object unavailable");
          },
        }),
      },
    });

    const res = await worker.fetch(post({ message: "hi" }), env, ctx);

    expect(res.status).toBe(503);
    expect(state.calls).toBe(0);
  });

  it("6. returns 429 with Retry-After when over the limit", async () => {
    const state = stubGemini();
    const env = makeEnv({
      RATE_LIMITER: {
        idFromName: (name) => name,
        get: () => ({
          hit: async () => ({ allowed: false, remaining: 0, resetAt: Date.now() + 30_000 }),
        }),
      },
    });

    const res = await worker.fetch(post({ message: "hi" }), env, ctx);

    expect(res.status).toBe(429);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(state.calls).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * 7. WhatsApp processing is disabled
 * ------------------------------------------------------------------ */

describe("WhatsApp disabled", () => {
  it("7. an inbound WhatsApp payload returns 501 and never reaches Gemini", async () => {
    const state = stubGemini();

    const res = await worker.fetch(
      post({ object: "whatsapp_business_account", entry: [{ changes: [] }] }),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(501);
    expect((await res.json()).error).toMatch(/disabled/);
    expect(state.calls).toBe(0);
  });
});

/* ------------------------------------------------------------------ *
 * 9-11. Gemini failure handling
 * ------------------------------------------------------------------ */

describe("Gemini failures", () => {
  it("9. retries once after a transient 503 and then succeeds", async () => {
    const state = stubGemini((n) =>
      n === 1
        ? new Response(JSON.stringify({ error: { message: "overloaded" } }), { status: 503 })
        : geminiOk()
    );

    const res = await worker.fetch(post({ message: "hi" }), makeEnv(), ctx);

    expect(res.status).toBe(200);
    expect(state.calls).toBe(2);
    expect(await res.json()).toEqual({ reply: "hi from gemini", mediaProcessed: 0 });
  });

  it("10. a permanent 400 returns 502 without leaking the upstream detail", async () => {
    stubGemini(
      () =>
        new Response(
          JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } }),
          { status: 400 }
        )
    );

    const res = await worker.fetch(post({ message: "hi" }), makeEnv(), ctx);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body).toEqual({ error: "AI request failed" });
    expect(JSON.stringify(body)).not.toMatch(/API key/);
  });

  it("11. a network error returns 502", async () => {
    stubGemini(() => {
      throw new Error("socket hang up");
    });

    const res = await worker.fetch(post({ message: "hi" }), makeEnv(), ctx);

    expect(res.status).toBe(502);
  });
});

/* ------------------------------------------------------------------ *
 * 12-13. Webhook verification handshake
 * ------------------------------------------------------------------ */

describe("handshake", () => {
  it("12. echoes the challenge for the correct verify token", async () => {
    const res = await worker.fetch(
      new Request(
        `https://worker.example.com/?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=abc123`
      ),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("abc123");
  });

  it("13. returns 403 for the wrong verify token", async () => {
    const res = await worker.fetch(
      new Request(
        "https://worker.example.com/?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123"
      ),
      makeEnv(),
      ctx
    );

    expect(res.status).toBe(403);
  });
});

/* ------------------------------------------------------------------ *
 * 14-15. Response headers
 * ------------------------------------------------------------------ */

describe("response headers", () => {
  it("14. honours ALLOWED_ORIGIN for CORS", async () => {
    stubGemini();

    const res = await worker.fetch(
      post({ message: "hi" }, { Origin: "https://evil.example" }),
      makeEnv({ ALLOWED_ORIGIN: "https://app.example" }),
      ctx
    );

    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example");
  });

  it("14a. uses the app's origin instead of a wildcard CORS default", async () => {
    const res = await worker.fetch(
      new Request("https://worker.example.com/", { headers: { Origin: "https://untrusted.example" } }),
      makeEnv(),
      ctx
    );

    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://machokoto1.github.io");
    expect(res.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
  });

  it("15. sets X-Content-Type-Options: nosniff", async () => {
    stubGemini();

    const res = await worker.fetch(post({ message: "hi" }), makeEnv(), ctx);

    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});

