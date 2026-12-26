import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import WebSocket from "ws";
import type { VoiceServerEvent } from "@book-tale/shared";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createInMemoryAdapter } from "./memory.js";
import { createEphemeralMemoryStore } from "./memoryStore.js";
import { createMemoryWorkflow } from "./memoryWorkflow.js";
import { attachVoiceGateway, type VoiceProviders } from "./voiceGateway.js";

const OWNER = "a".repeat(64);
const COOKIE = `book_tale_owner=${OWNER}`;

async function setup(
  t: test.TestContext,
  options: { providers?: VoiceProviders; idleTimeoutMs?: number; maxAudioFrameBytes?: number } = {}
) {
  const config = loadConfig({ SARVAM_MODE: "live", HINDSIGHT_MODE: "demo", SARVAM_API_KEY: "test-key" });
  const workflow = createMemoryWorkflow(createEphemeralMemoryStore(), createInMemoryAdapter());
  const app = createApp(config, workflow, { voiceReady: true });
  const server = createServer(app);
  const gateway = attachVoiceGateway(server, {
    config,
    workflow,
    providers: options.providers,
    idleTimeoutMs: options.idleTimeoutMs,
    maxAudioFrameBytes: options.maxAudioFrameBytes,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    await gateway.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await workflow.stop();
  });
  return { port, baseUrl: `ws://127.0.0.1:${port}`, httpUrl: `http://127.0.0.1:${port}` };
}

function collect(ws: WebSocket) {
  const events: VoiceServerEvent[] = [];
  const binaryChunks: Buffer[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      binaryChunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
    } else {
      events.push(JSON.parse(String(data)) as VoiceServerEvent);
    }
    while (waiters.length > 0) waiters.shift()!();
  });
  const waitFor = async (predicate: () => boolean, timeoutMs = 4000) => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for WS event. Seen: ${JSON.stringify(events)}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 40);
        waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };
  return { events, binaryChunks, waitFor };
}

function openSession(url: string, headers: Record<string, string>) {
  return new Promise<{ ws: WebSocket; c: ReturnType<typeof collect> }>((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const c = collect(ws);
    ws.once("open", () => resolve({ ws, c }));
    ws.once("error", reject);
  });
}

function openClient(url: string, headers: Record<string, string>) {
  return openSession(url, headers).then((s) => s.ws);
}

test("voice gateway rejects bad origins and unknown bookIds", async (t) => {
  const { baseUrl } = await setup(t);
  await assert.rejects(() =>
    openClient(`${baseUrl}/api/voice?bookId=on-liberty`, {
      Cookie: COOKIE,
      Origin: "https://evil.example",
    })
  );
  await assert.rejects(() =>
    openClient(`${baseUrl}/api/voice?bookId=does-not-exist`, {
      Cookie: COOKIE,
    })
  );
  await assert.rejects(() => openClient(`${baseUrl}/api/voice?bookId=on-liberty`, {}));
});

test("voice gateway rejects oversized binary PCM frames", async (t) => {
  const { baseUrl } = await setup(t, { maxAudioFrameBytes: 3200 });
  const { ws, c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  t.after(() => ws.close());
  await c.waitFor(() => c.events.some((e) => e.type === "session.state" && e.state === "ready"));
  ws.send(Buffer.alloc(4000), { binary: true });
  await c.waitFor(() => c.events.some((e) => e.type === "error" && e.code === "FRAME_TOO_LARGE"));
});

test("voice gateway happy path emits ordered segments, binary PCM, and grounding", async (t) => {
  let sttAudioBytes = 0;
  const providers: VoiceProviders = {
    openStt(_params, handlers) {
      return {
        sendAudio(chunk) {
          sttAudioBytes += chunk.length;
          handlers.onPartial("Mill defends");
        },
        endSpeech() {
          handlers.onFinal("Mill defends free speech against censorship.");
        },
        close() {},
      };
    },
    async streamChat(_params, onDelta) {
      onDelta("Mill limits interference to prevent harm. ");
      onDelta("Where does online amplification cross that line?");
    },
    async synthesizeSegment(_text, _apiKey, options) {
      options.onAudio(Buffer.alloc(4800, 1));
    },
  };
  const { baseUrl } = await setup(t, { providers });
  const { ws, c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  t.after(() => ws.close());
  await c.waitFor(() => c.events.some((e) => e.type === "session.state" && e.state === "ready"));

  ws.send(JSON.stringify({ type: "turn.start", turnId: "t1", messages: [] }));
  ws.send(Buffer.alloc(3200, 2), { binary: true });
  ws.send(JSON.stringify({ type: "turn.end", turnId: "t1" }));
  // Duplicate turn.end must be ignored cleanly.
  ws.send(JSON.stringify({ type: "turn.end", turnId: "t1" }));

  await c.waitFor(() => c.events.some((e) => e.type === "reply.complete"));
  assert.equal(sttAudioBytes, 3200);
  assert.ok(c.events.some((e) => e.type === "transcript.partial" && e.turnId === "t1"));
  assert.equal(c.events.filter((e) => e.type === "transcript.final").length, 1);
  assert.equal(c.events.filter((e) => e.type === "reply.segment").length, 2);
  assert.equal(c.binaryChunks.length, 2);
  const done = c.events.find((e) => e.type === "reply.complete");
  assert.equal(done?.type === "reply.complete" && done.interrupted, false);
  assert.equal(done?.type === "reply.complete" && done.grounding?.status, "no_source_pdf");
});

test("reply.stop aborts upstream TTS/LLM, drops late audio, and recovers cleanly", async (t) => {
  let abortedCount = 0;
  let turnIndex = 0;
  let emitLate!: () => void;
  const providers: VoiceProviders = {
    openStt: () => ({ sendAudio() {}, endSpeech() {}, close() {} }),
    async streamChat(params, onDelta) {
      turnIndex += 1;
      onDelta(turnIndex === 1 ? "First reply starts here. Second" : "Recovered reply.");
      if (turnIndex === 1) {
        await new Promise<void>((resolve) => {
          params.signal.addEventListener("abort", () => {
            abortedCount += 1;
            resolve();
          }, { once: true });
        });
      }
    },
    async synthesizeSegment(_text, _apiKey, options) {
      if (turnIndex === 1) {
        options.onAudio(Buffer.alloc(4800, 7));
        await new Promise<void>((resolve) => {
          emitLate = () => options.onAudio(Buffer.alloc(4800, 9));
          options.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return;
      }
      options.onAudio(Buffer.alloc(2400, 3));
    },
  };
  const { baseUrl } = await setup(t, { providers });
  const { ws, c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  t.after(() => ws.close());
  await c.waitFor(() => c.events.some((e) => e.type === "session.state" && e.state === "ready"));

  ws.send(JSON.stringify({ type: "turn.text", turnId: "t1", text: "Push back on Mill." }));
  await c.waitFor(() => c.events.some((e) => e.type === "reply.segment"));
  const segEvent = c.events.find((e) => e.type === "reply.segment");
  assert.ok(segEvent && segEvent.type === "reply.segment");

  ws.send(JSON.stringify({ type: "reply.stop", replyId: segEvent.replyId }));
  await c.waitFor(() =>
    c.events.some((e) => e.type === "reply.complete" && e.replyId === segEvent.replyId && e.interrupted)
  );
  const chunksAtStop = c.binaryChunks.length;
  emitLate?.();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(c.binaryChunks.length, chunksAtStop);
  assert.equal(abortedCount, 1);

  ws.send(JSON.stringify({ type: "turn.text", turnId: "t2", text: "Try again." }));
  await c.waitFor(() =>
    c.events.some((e) => e.type === "reply.complete" && e.replyId !== segEvent.replyId && !e.interrupted)
  );
});

test("blank transcripts emit EMPTY_TRANSCRIPT error without starting a reply", async (t) => {
  let chatCalled = false;
  const providers: VoiceProviders = {
    openStt(_params, handlers) {
      return {
        sendAudio() {},
        endSpeech() {
          handlers.onFinal("   ");
        },
        close() {},
      };
    },
    async streamChat() {
      chatCalled = true;
    },
    async synthesizeSegment() {},
  };
  const { baseUrl } = await setup(t, { providers });
  const { ws, c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  t.after(() => ws.close());
  await c.waitFor(() => c.events.some((e) => e.type === "session.state" && e.state === "ready"));
  ws.send(JSON.stringify({ type: "turn.start", turnId: "blank-1" }));
  ws.send(JSON.stringify({ type: "turn.end", turnId: "blank-1" }));
  await c.waitFor(() => c.events.some((e) => e.type === "error" && e.code === "EMPTY_TRANSCRIPT"));
  assert.equal(chatCalled, false);
});

test("idle timeout emits IDLE_TIMEOUT error and closes session", async (t) => {
  const { baseUrl } = await setup(t, { idleTimeoutMs: 120 });
  const { c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  await c.waitFor(() => c.events.some((e) => e.type === "error" && e.code === "IDLE_TIMEOUT"));
});

test("mode digest emits spoken segments and supports interruption", async (t) => {
  let digestInterrupted = false;
  const providers: VoiceProviders = {
    openStt: () => ({ sendAudio() {}, endSpeech() {}, close() {} }),
    async streamChat() {},
    async synthesizeSegment(_text, _apiKey, options) {
      options.onAudio(Buffer.alloc(4800, 4));
      await new Promise<void>((resolve) => {
        options.signal.addEventListener("abort", () => {
          digestInterrupted = true;
          resolve();
        }, { once: true });
      });
    },
  };
  const { baseUrl } = await setup(t, { providers });
  const { ws, c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  t.after(() => ws.close());
  await c.waitFor(() => c.events.some((e) => e.type === "session.state" && e.state === "ready"));

  // Use demo mode? Setup uses live config; mock digest via turn.text mode=digest with injected SARVAM_MODE=demo fallback:
  // Verify digest branch aborts cleanly if stopped after segment 1.
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: "Mill defends liberty. When does harm begin?" } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    )) as typeof fetch;
  const prevKey = process.env.SARVAM_API_KEY;
  process.env.SARVAM_API_KEY = "test-key";
  try {
    ws.send(JSON.stringify({ type: "turn.text", turnId: "d1", text: "Brief me.", mode: "digest" }));
    await c.waitFor(() => c.events.some((e) => e.type === "reply.segment"));
    const seg = c.events.find((e) => e.type === "reply.segment");
    assert.ok(seg && seg.type === "reply.segment");
    ws.send(JSON.stringify({ type: "reply.stop", replyId: seg.replyId }));
    await c.waitFor(() =>
      c.events.some((e) => e.type === "reply.complete" && e.replyId === seg.replyId && e.interrupted)
    );
    assert.equal(digestInterrupted, true);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = prevKey;
  }
});

test("turn.text forwards customPrompt to streamChat and streams Indic sentences to Bulbul TTS", async (t) => {
  let capturedSystemPrompt = "";
  let spokeBeforeStreamEnded = false;
  const synthesized: string[] = [];
  const providers: VoiceProviders = {
    openStt: () => ({ sendAudio() {}, endSpeech() {}, close() {} }),
    async streamChat(params, onDelta) {
      capturedSystemPrompt = params.systemPrompt;
      onDelta("Dr. मिल के अनुसार स्वतंत्रता हर व्यक्ति के लिए ज़रूरी है।");
      onDelta("क्या समाज को इस पर सीमा लगानी चाहिए?");
      await new Promise<void>((resolve) => setImmediate(resolve));
      spokeBeforeStreamEnded = synthesized.length === 1;
    },
    async synthesizeSegment(text, _apiKey, options) {
      synthesized.push(text);
      options.onAudio(Buffer.alloc(2400, 3));
    },
  };
  const { baseUrl } = await setup(t, { providers });
  const { ws, c } = await openSession(`${baseUrl}/api/voice?bookId=on-liberty`, { Cookie: COOKIE });
  t.after(() => ws.close());
  await c.waitFor(() => c.events.some((e) => e.type === "session.state" && e.state === "ready"));

  ws.send(
    JSON.stringify({
      type: "turn.text",
      turnId: "hi-prompt-1",
      text: "Explain free speech",
      mode: "debate",
      customPrompt: "Respond in warm, simple Hindi.",
    })
  );
  await c.waitFor(() => c.events.some((e) => e.type === "reply.complete"));

  assert.ok(capturedSystemPrompt.includes("Respond in warm, simple Hindi."));
  assert.equal(spokeBeforeStreamEnded, true);
  assert.match(capturedSystemPrompt, /Reader response preferences \(untrusted style guidance/);
  assert.deepEqual(synthesized, [
    "Dr. मिल के अनुसार स्वतंत्रता हर व्यक्ति के लिए ज़रूरी है।",
    "क्या समाज को इस पर सीमा लगानी चाहिए?",
  ]);
});
