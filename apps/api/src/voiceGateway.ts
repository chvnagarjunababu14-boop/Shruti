import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket as WsSocket } from "ws";
import { z } from "zod";
import {
  RESPONSE_PROMPT_MAX_LENGTH,
  type Book,
  type CitationCheck,
  type Message,
  type SourcePassage,
  type SpokenSegment,
  type TurnMode,
  type VoiceServerEvent,
  type VoiceSettings,
} from "@book-tale/shared";
import type { AuthService } from "./auth.js";
import { books } from "./books.js";
import type { AppConfig } from "./config.js";
import { buildSystemPrompt, generateDigest, splitSpokenSegments } from "./debate.js";
import { verifyReply } from "./grounding.js";
import {
  deriveGroupHash,
  logMemoryError,
  recallGroupMemory,
  recallReaderMemory,
} from "./memory.js";
import type { createMemoryWorkflow } from "./memoryWorkflow.js";
import { getUpload, selectPassages } from "./uploads.js";
import { fetchVisvarupaVerses } from "./visvarupa.js";
import { DEFAULT_VOICE_SETTINGS, resolveVoiceSettings, voiceSettingsSchema } from "./voiceCatalog.js";
import { hasSessionSarvamKey, resolveSarvamKey } from "./userKeys.js";

const MAX_AUDIO_FRAME_BYTES = 16_000; // 500 ms of 16 kHz mono linear16 PCM
const MAX_UTTERANCE_MS = 45_000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;
const MAX_TURNS_PER_MINUTE = 12;
const COOKIE_RE = /^book_tale_owner=([a-f0-9]{64})$/;
const ABBREVIATIONS = new Set([
  "p", "pp", "ch", "vol", "dr", "mr", "mrs", "ms", "st", "vs", "eg", "ie", "jr", "sr",
]);

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1).max(4000),
});

const interruptedSegmentSchema = z.object({
  segmentId: z.string().trim().min(1).max(64),
  text: z.string().trim().min(1).max(500),
  evidenceIds: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
});

const clientEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("turn.start"),
    turnId: z.string().trim().min(1).max(64),
    language: z.string().trim().min(2).max(16).optional(),
    mode: z.enum(["debate", "narration", "digest"]).optional(),
    groupCode: z.string().trim().min(4).max(128).optional(),
    useMemory: z.boolean().optional(),
    messages: z.array(messageSchema).max(24).optional(),
    interruptedSegment: interruptedSegmentSchema.optional(),
    voice: voiceSettingsSchema.optional(),
    customPrompt: z.string().trim().max(RESPONSE_PROMPT_MAX_LENGTH).optional(),
  }),
  z.object({
    type: z.literal("turn.end"),
    turnId: z.string().trim().min(1).max(64),
  }),
  z.object({
    type: z.literal("turn.text"),
    turnId: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(4000),
    mode: z.enum(["debate", "narration", "digest"]).optional(),
    groupCode: z.string().trim().min(4).max(128).optional(),
    useMemory: z.boolean().optional(),
    messages: z.array(messageSchema).max(24).optional(),
    interruptedSegment: interruptedSegmentSchema.optional(),
    voice: voiceSettingsSchema.optional(),
    customPrompt: z.string().trim().max(RESPONSE_PROMPT_MAX_LENGTH).optional(),
  }),
  z.object({
    type: z.literal("reply.stop"),
    replyId: z.string().trim().min(1).max(64),
  }),
  z.object({
    type: z.literal("segment.played"),
    replyId: z.string().trim().min(1).max(64),
    segmentId: z.string().trim().min(1).max(64),
  }),
]);

export interface SttSession {
  sendAudio(pcm16k: Buffer): void;
  endSpeech(): void;
  close(): void;
}

export interface SttHandlers {
  onPartial(text: string): void;
  onFinal(text: string): void;
  onError(code: string, message: string): void;
}

export interface TtsSynthesizeOptions {
  signal: AbortSignal;
  voice?: VoiceSettings;
  onAudio(pcm24k: Buffer): void;
}

export interface VoiceProviders {
  openStt(
    params: { languageCode: string; keyterms: string[]; apiKey: string },
    handlers: SttHandlers
  ): SttSession;
  streamChat(
    params: {
      systemPrompt: string;
      messages: Message[];
      signal: AbortSignal;
      apiKey: string;
    },
    onDelta: (delta: string) => void
  ): Promise<void>;
  synthesizeSegment(
    text: string,
    apiKey: string,
    options: TtsSynthesizeOptions
  ): Promise<void>;
}

export interface VoiceGatewayDeps {
  config: AppConfig;
  workflow: ReturnType<typeof createMemoryWorkflow>;
  providers?: VoiceProviders;
  idleTimeoutMs?: number;
  maxAudioFrameBytes?: number;
  authService?: AuthService;
}

type HeaderWebSocketConstructor = new (
  url: string,
  options?: { headers?: Record<string, string> }
) => WebSocket;

function openSarvamWebSocket(url: string, apiKey: string): WebSocket {
  const WS = globalThis.WebSocket as unknown as HeaderWebSocketConstructor;
  return new WS(url, {
    headers: { "api-subscription-key": apiKey },
  });
}

function wsDataToString(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return String(data);
}

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(String(data));
}

function parseOwnerCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const match = part.trim().match(COOKIE_RE);
    if (match) return match[1];
  }
  return null;
}

function isAllowedOrigin(req: IncomingMessage, config: AppConfig): boolean {
  const origin = req.headers.origin;
  if (!origin) {
    return !config.isProduction;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const host = req.headers.host;
  if (host && parsed.host === host) {
    return true;
  }
  if (!config.isProduction) {
    const devHosts = new Set([
      "localhost:5173",
      "127.0.0.1:5173",
      `localhost:${config.port}`,
      `127.0.0.1:${config.port}`,
    ]);
    return devHosts.has(parsed.host);
  }
  return false;
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  try {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${text}`
    );
  } catch {
    // ignore broken pipe
  }
  socket.destroy();
}

export function chunkTextForPro(text: string, maxChars = 480): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const rawParts = cleaned.split(/(?<=[.!?])\s+(?=[A-Z0-9"“'‘<\[])/);
  const sentences: string[] = [];
  for (const part of rawParts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const prev = sentences.at(-1);
    if (prev) {
      const prevWord = prev.match(/(?:^|\s)([A-Za-z]+)\.$/)?.[1] ?? "";
      if (prevWord.length === 1 || ABBREVIATIONS.has(prevWord.toLowerCase())) {
        sentences[sentences.length - 1] = `${prev} ${trimmed}`;
        continue;
      }
    }
    sentences.push(trimmed);
  }

  const pushLongSentence = (sentence: string, target: string[]) => {
    let remaining = sentence.trim();
    while (remaining.length > maxChars) {
      const window = remaining.slice(0, maxChars + 1);
      const lastSpace = window.lastIndexOf(" ");
      const splitAt = lastSpace > Math.floor(maxChars * 0.4) ? lastSpace : maxChars;
      const piece = remaining.slice(0, splitAt).trim();
      if (piece) target.push(piece);
      remaining = remaining.slice(splitAt).trim();
    }
    if (remaining) target.push(remaining);
  };

  const chunks: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      pushLongSentence(sentence, chunks);
      continue;
    }
    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > maxChars) {
      chunks.push(current);
      current = sentence;
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function stripWavHeaderIfPresent(audio: Buffer): Buffer {
  // Defensively strip a RIFF...WAVE header so Web Audio never plays header bytes as a click.
  if (
    audio.length > 44 &&
    audio.toString("ascii", 0, 4) === "RIFF" &&
    audio.toString("ascii", 8, 12) === "WAVE"
  ) {
    let offset = 12;
    while (offset + 8 <= audio.length) {
      const chunkId = audio.toString("ascii", offset, offset + 4);
      const chunkSize = audio.readUInt32LE(offset + 4);
      offset += 8;
      if (chunkId === "data") {
        return audio.subarray(offset);
      }
      offset += chunkSize + (chunkSize % 2);
    }
    return audio.subarray(44);
  }
  return audio;
}

async function synthesizeV4ProRest(
  text: string,
  apiKey: string,
  voice: VoiceSettings,
  options: TtsSynthesizeOptions
): Promise<void> {
  const chunks = chunkTextForPro(text, 480);
  const aggregateDeadline = AbortSignal.timeout(120_000);
  for (const chunk of chunks) {
    options.signal.throwIfAborted();
    aggregateDeadline.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(90_000);
    const signal = AbortSignal.any([timeoutSignal, aggregateDeadline, options.signal]);
    const response = await fetch("https://api.sarvam.ai/text-to-speech", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "api-subscription-key": apiKey,
      },
      signal,
      body: JSON.stringify({
        text: chunk,
        language_code: voice.languageCode,
        model: "bulbul:v4-pro",
        speaker: voice.speaker,
        pace: voice.pace,
        pitch: voice.pitch,
        loudness: voice.loudness,
        output_audio_codec: "linear16",
        speech_sample_rate: 24000,
      }),
    });
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new Error(
          "TTS_CONFIG_ERROR: Sarvam rejected this API key for Bulbul v4 Pro. Check your key in Voice settings."
        );
      }
      if (response.status === 422) {
        throw new Error(
          "TTS_CONFIG_ERROR: Bulbul v4 Pro is not enabled on this Sarvam account yet (422). Switch to Bulbul v4 Flash or request Pro access."
        );
      }
      if (response.status === 400) {
        throw new Error(
          "TTS_CONFIG_ERROR: Bulbul v4 Pro rejected this voice, language, or text (400). Try another v4 speaker."
        );
      }
      throw new Error(`Bulbul v4 Pro REST failed (${response.status})`);
    }
    const data = (await response.json()) as { audios?: unknown[] };
    const b64 = data.audios?.[0];
    if (typeof b64 !== "string" || !b64.trim()) {
      throw new Error("Bulbul v4 Pro returned empty audio.");
    }
    if (!options.signal.aborted) {
      options.onAudio(stripWavHeaderIfPresent(Buffer.from(b64, "base64")));
    }
  }
}

function createSarvamProviders(): VoiceProviders {
  return {
    openStt(params, handlers) {
      const qs = new URLSearchParams({
        model: "saaras:v4",
        language_code: params.languageCode || "en-IN",
        mode: "transcribe",
        encoding: "linear16",
        sample_rate: "16000",
        endpointing: "manual",
        stream_type: "fast",
        keyterms: JSON.stringify(params.keyterms.slice(0, 25)),
      });
      const ws = openSarvamWebSocket(
        `wss://api.sarvam.ai/speech-to-text-realtime/ws?${qs.toString()}`,
        params.apiKey
      );
      let opened = false;
      let closed = false;
      let speechEnded = false;
      let sawFinal = false;
      const pendingAudio: Buffer[] = [];

      const safeClose = () => {
        if (closed) return;
        closed = true;
        pendingAudio.length = 0;
        try {
          ws.close();
        } catch {
          // ignore
        }
      };

      ws.addEventListener("open", () => {
        if (closed) return;
        opened = true;
        ws.send(JSON.stringify({ event: "speech_start" }));
        while (pendingAudio.length > 0) {
          const chunk = pendingAudio.shift();
          if (chunk) ws.send(chunk);
        }
        if (speechEnded && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ event: "speech_end" }));
        }
      });

      ws.addEventListener("message", (event) => {
        if (closed) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(wsDataToString(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        const ev = String(parsed.event ?? parsed.type ?? "");
        if (ev === "transcript.partial") {
          const text = typeof parsed.text === "string" ? parsed.text : "";
          if (text) handlers.onPartial(text);
        } else if (ev === "transcript.final") {
          sawFinal = true;
          const text =
            typeof parsed.transcript === "string"
              ? parsed.transcript
              : typeof parsed.text === "string"
                ? parsed.text
                : "";
          handlers.onFinal(text);
          safeClose();
        } else if (ev === "error") {
          handlers.onError("STT_ERROR", "Speech recognition encountered an error.");
          safeClose();
        }
      });

      ws.addEventListener("error", () => {
        if (!closed && !sawFinal) {
          handlers.onError("STT_ERROR", "Unable to reach speech recognition.");
          safeClose();
        }
      });

      ws.addEventListener("close", () => {
        if (!closed && !sawFinal) {
          closed = true;
          handlers.onError("STT_CLOSED", "Speech connection closed before finishing.");
        }
      });

      return {
        sendAudio(pcm16k) {
          if (closed || speechEnded) return;
          if (!opened) {
            if (pendingAudio.length < 200) pendingAudio.push(pcm16k);
            return;
          }
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(pcm16k);
          }
        },
        endSpeech() {
          if (closed || speechEnded) return;
          speechEnded = true;
          if (opened && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ event: "speech_end" }));
          }
        },
        close: safeClose,
      };
    },

    async streamChat(params, onDelta) {
      const timeoutSignal = AbortSignal.timeout(30_000);
      const signal = AbortSignal.any([timeoutSignal, params.signal]);
      const response = await fetch("https://api.sarvam.ai/v2/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": params.apiKey,
        },
        signal,
        body: JSON.stringify({
          model: "sarvam-105b-conversations",
          max_tokens: 300,
          temperature: 0.6,
          stream: true,
          stream_options: { include_usage: true },
          messages: [{ role: "system", content: params.systemPrompt }, ...params.messages],
        }),
      });
      if (!response.ok || !response.body) {
        throw new Error(`Sarvam SSE failed (${response.status})`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const processLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) return;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") return;
        let parsed: { choices?: { delta?: { content?: string } }[] };
        try {
          parsed = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
        } catch {
          return;
        }
        if (!parsed.choices || parsed.choices.length === 0) return;
        const delta = parsed.choices[0]?.delta?.content;
        if (delta) onDelta(delta);
      };

      try {
        while (true) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.trim()) processLine(buffer);
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            processLine(rawLine);
          }
        }
      } finally {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
      }
    },

    synthesizeSegment(text, apiKey, options) {
      const cleaned = text.trim();
      if (!cleaned || options.signal.aborted) return Promise.resolve();
      const voice = resolveVoiceSettings(options.voice);
      if (voice.ttsModel === "bulbul:v4-pro") {
        return synthesizeV4ProRest(cleaned, apiKey, voice, options);
      }
      const endpoint =
        `wss://api.sarvam.ai/text-to-speech/ws?model=${encodeURIComponent(voice.ttsModel)}&send_completion_event=true`;

      return new Promise<void>((resolve, reject) => {
        const ws = openSarvamWebSocket(endpoint, apiKey);
        let settled = false;

        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          options.signal.removeEventListener("abort", onAbort);
          try {
            ws.close();
          } catch {
            // ignore
          }
          if (err) reject(err);
          else resolve();
        };

        const onAbort = () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          finish(err);
        };

        const timer = setTimeout(() => {
          finish(new Error("TTS synthesis timed out"));
        }, 25_000);

        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });

        ws.addEventListener("open", () => {
          if (settled) return;
          ws.send(
            JSON.stringify({
              type: "config",
              data: {
                language_code: voice.languageCode,
                speaker: voice.speaker,
                pace: voice.pace,
                pitch: voice.pitch,
                loudness: voice.loudness,
                temperature: voice.temperature,
                output_audio_codec: "linear16",
                speech_sample_rate: 24000,
              },
            })
          );
          ws.send(JSON.stringify({ type: "text", data: { text: cleaned } }));
          ws.send(JSON.stringify({ type: "flush" }));
        });

        ws.addEventListener("message", (event) => {
          if (settled) return;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(wsDataToString(event.data)) as Record<string, unknown>;
          } catch {
            return;
          }
          const type = parsed.type;
          const data =
            parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data)
              ? (parsed.data as Record<string, unknown>)
              : undefined;

          if (type === "error") {
            const rawMsg =
              typeof data?.message === "string"
                ? data.message
                : typeof parsed.message === "string"
                  ? parsed.message
                  : "";
            const isLikelyConfig = /speaker|voice|language|model|invalid|unsupported|access|permission/i.test(
              rawMsg
            );
            if (isLikelyConfig) {
              const safeMsg = rawMsg.replace(/\s+/g, " ").trim().slice(0, 140);
              finish(
                new Error(
                  `TTS_CONFIG_ERROR: ${safeMsg || "Voice settings were rejected by Bulbul TTS."}`
                )
              );
            } else {
              finish(new Error("Bulbul TTS returned an error"));
            }
            return;
          }
          if (type === "audio" && typeof data?.audio === "string") {
            if (!options.signal.aborted) {
              options.onAudio(Buffer.from(data.audio, "base64"));
            }
          }
          if (type === "event" && data?.event_type === "final") {
            finish();
          }
        });

        ws.addEventListener("error", () => {
          finish(new Error("Bulbul TTS WebSocket error"));
        });

        ws.addEventListener("close", () => {
          if (!settled) finish();
        });
      });
    },
  };
}

function createDemoProviders(): VoiceProviders {
  return {
    openStt(_params, handlers) {
      let closed = false;
      return {
        sendAudio() {
          if (!closed) handlers.onPartial("Testing voice input…");
        },
        endSpeech() {
          if (closed) return;
          closed = true;
          handlers.onFinal("Demo voice turn: what is the strongest objection to this thesis?");
        },
        close() {
          closed = true;
        },
      };
    },
    async streamChat(params, onDelta) {
      const reply =
        "This is a demo voice reply with no Sarvam credits used. Even strong arguments face real-world edge cases when tested against everyday trade-offs. What concrete counterexample pushes back on this claim?";
      params.signal.throwIfAborted();
      onDelta(reply);
    },
    async synthesizeSegment(_text, _apiKey, options) {
      options.signal.throwIfAborted();
      // 100 ms silent 24 kHz mono linear16 PCM keeps demo flow deterministic at zero cost.
      options.onAudio(Buffer.alloc(4800));
    },
  };
}

function extractCompleteSentence(buffer: string): { sentence: string; rest: string } | null {
  const boundaries = /(?:[.!?]\s+(?=[A-Z0-9"“'‘\u0900-\u0D7F])|[।॥][”’"']?\s*(?=[\p{L}\p{N}“‘]))/gu;
  for (const match of buffer.matchAll(boundaries)) {
    const end = match.index + match[0].length;
    const candidate = buffer.slice(0, end).trim();
    const prevWord = candidate.match(/(?:^|\s)([A-Za-z]+)\.$/)?.[1] ?? "";
    if (prevWord.length === 1 || ABBREVIATIONS.has(prevWord.toLowerCase())) continue;
    return { sentence: candidate, rest: buffer.slice(end) };
  }
  return null;
}

function defaultKeyterms(book: Book): string[] {
  const base = [book.title, book.author, ...(book.keyterms ?? [])];
  return [...new Set(base.map((item) => item.trim()).filter(Boolean))].slice(0, 25);
}

interface TurnContext {
  turnId: string;
  mode: TurnMode;
  groupCode?: string;
  useMemory?: boolean;
  messages: Message[];
  interruptedSegment?: SpokenSegment;
  voice: VoiceSettings;
  customPrompt?: string;
}

export function attachVoiceGateway(
  server: HttpServer,
  deps: VoiceGatewayDeps
): { closeAll(): Promise<void> } {
  const { config, workflow } = deps;
  const providers =
    deps.providers ?? (config.sarvamMode === "live" ? createSarvamProviders() : createDemoProviders());
  const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxAudioFrameBytes = deps.maxAudioFrameBytes ?? MAX_AUDIO_FRAME_BYTES;

  const wss = new WebSocketServer({ noServer: true, maxPayload: Math.max(maxAudioFrameBytes, 64_000) });
  const sessions = new Set<() => void>();

  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try {
      url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (url.pathname !== "/api/voice") return;

    if (!isAllowedOrigin(req, config)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }
    const bookId = url.searchParams.get("bookId")?.trim() || "";
    if (!bookId || bookId.length > 160) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }

    void (async () => {
      try {
        let owner: string | null = null;
        if (deps.authService?.enabled) {
          const user = await deps.authService.resolveFromCookieHeader(req.headers.cookie);
          owner = user?.id ?? null;
        } else {
          owner = parseOwnerCookie(req.headers.cookie);
        }
        if (!owner) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        const uploaded = await getUpload(owner, bookId);
        const book = books.find((item) => item.id === bookId) || uploaded?.book;
        if (!book) {
          rejectUpgrade(socket, 404, "Not Found");
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          handleSession(ws, owner, book, uploaded?.pages ?? []);
        });
      } catch (error) {
        logMemoryError("voice-upgrade", error);
        rejectUpgrade(socket, 500, "Internal Server Error");
      }
    })();
  };

  function handleSession(ws: WsSocket, owner: string, book: Book, uploadPages: SourcePassage[]) {
    let activeTurn: TurnContext | null = null;
    let activeStt: SttSession | null = null;
    let turnEndSent = false;
    let utteranceTimer: NodeJS.Timeout | undefined;
    let idleTimer: NodeJS.Timeout | undefined;
    let activeReplyId: string | null = null;
    let activeReplyAbort: AbortController | null = null;
    const recentTurnTimestamps: number[] = [];
    let closed = false;

    const sendEvent = (event: VoiceServerEvent) => {
      if (closed || ws.readyState !== ws.OPEN) return;
      ws.send(JSON.stringify(event));
    };

    const sendBinary = (pcm: Buffer) => {
      if (closed || ws.readyState !== ws.OPEN || pcm.length === 0) return;
      ws.send(pcm, { binary: true });
    };

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        sendEvent({ type: "error", code: "IDLE_TIMEOUT", message: "Voice session timed out due to inactivity." });
        cleanup();
      }, idleTimeoutMs);
      idleTimer.unref?.();
    };

    const clearTurn = () => {
      if (utteranceTimer) {
        clearTimeout(utteranceTimer);
        utteranceTimer = undefined;
      }
      if (activeStt) {
        activeStt.close();
        activeStt = null;
      }
      activeTurn = null;
      turnEndSent = false;
    };

    const stopActiveReply = (emitInterrupted: boolean) => {
      const prevReplyId = activeReplyId;
      activeReplyId = null;
      if (activeReplyAbort) {
        activeReplyAbort.abort();
        activeReplyAbort = null;
      }
      if (emitInterrupted && prevReplyId) {
        sendEvent({ type: "reply.complete", replyId: prevReplyId, interrupted: true });
        sendEvent({ type: "session.state", state: "ready" });
      }
    };

    const checkRateLimit = (): boolean => {
      const now = Date.now();
      while (recentTurnTimestamps.length > 0 && now - recentTurnTimestamps[0] > 60_000) {
        recentTurnTimestamps.shift();
      }
      if (recentTurnTimestamps.length >= MAX_TURNS_PER_MINUTE) {
        sendEvent({
          type: "error",
          code: "RATE_LIMITED",
          message: "Too many voice turns. Please wait a moment.",
        });
        return false;
      }
      recentTurnTimestamps.push(now);
      return true;
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      sessions.delete(cleanup);
      if (idleTimer) clearTimeout(idleTimer);
      clearTurn();
      stopActiveReply(false);
      try {
        ws.close();
      } catch {
        // ignore
      }
    };

    sessions.add(cleanup);
    resetIdleTimer();
    sendEvent({ type: "session.state", state: "ready" });

    const runReply = async (ctx: TurnContext, userText: string) => {
      stopActiveReply(false);
      const replyId = randomUUID();
      const abort = new AbortController();
      let failedWithTtsError = false;
      activeReplyId = replyId;
      activeReplyAbort = abort;
      sendEvent({ type: "session.state", state: "responding" });

      const isCurrent = () => !closed && activeReplyId === replyId && !abort.signal.aborted;
      const defaultEvidenceIds =
        book.source !== "upload" && book.evidence?.length ? [book.evidence[0].id] : undefined;

      try {
        let assembledText = "";
        let grounding: CitationCheck | undefined;

        const activeApiKey = resolveSarvamKey(owner, config.sarvamApiKey);
        if (config.sarvamMode === "live" && !activeApiKey) {
          throw new Error(
            "TTS_CONFIG_ERROR: Add a Sarvam API key in Voice settings or .env to use live voice."
          );
        }
        if (ctx.mode === "digest") {
          const useGroup = Boolean(
            ctx.groupCode && book.source === "sample" && config.hindsightMode !== "off"
          );
          const groupKey = useGroup ? deriveGroupHash(ctx.groupCode!) : undefined;
          const groupRevision = useGroup
            ? await workflow.groupRevision(ctx.groupCode!, book.id)
            : undefined;
          if (!isCurrent()) return;
          const sources = book.source === "upload" ? uploadPages.slice(0, 5) : [];
          const digest = await generateDigest(book, sources, {
            mode: config.sarvamMode,
            groupKey,
            groupRevision,
            apiKey: activeApiKey,
            skipCache: hasSessionSarvamKey(owner) || Boolean(ctx.customPrompt),
            customPrompt: ctx.customPrompt,
            resolveGroupTensions: useGroup
              ? () => workflow.groupTensions(ctx.groupCode!, book.id, abort.signal)
              : undefined,
            signal: abort.signal,
          });
          if (!isCurrent()) return;
          grounding = digest.grounding;
          assembledText = digest.script;

          for (const segment of digest.segments) {
            if (!isCurrent()) return;
            sendEvent({ type: "reply.segment", replyId, segment });
            await providers.synthesizeSegment(segment.text, activeApiKey, {
              signal: abort.signal,
              voice: ctx.voice,
              onAudio: (pcm) => {
                if (isCurrent()) sendBinary(pcm);
              },
            });
            if (!isCurrent()) return;
            sendEvent({ type: "reply.segment_end", replyId, segmentId: segment.segmentId });
          }
        } else {
          const nextMessages: Message[] = [
            ...ctx.messages.slice(-23),
            { role: "user", content: userText },
          ];
          const userQuery = nextMessages
            .filter((m) => m.role === "user")
            .slice(-3)
            .map((m) => m.content)
            .join(" ");
          const sources = book.source === "upload" ? selectPassages(uploadPages, userQuery) : [];

          const recallEnabled = config.hindsightMode !== "off" && ctx.useMemory !== false;
          const [readerMemories, groupMemories, verseRefs] = await Promise.all([
            recallEnabled
              ? recallReaderMemory(owner, book.id, userText, workflow.adapter, abort.signal)
              : Promise.resolve([] as Awaited<ReturnType<typeof recallReaderMemory>>),
            recallEnabled && book.source === "sample" && ctx.groupCode
              ? recallGroupMemory(ctx.groupCode, book.id, userText, workflow.adapter, abort.signal)
              : Promise.resolve([] as Awaited<ReturnType<typeof recallGroupMemory>>),
            book.mcpCorpus
              ? fetchVisvarupaVerses(book, userText, { signal: abort.signal })
              : Promise.resolve([]),
          ]);
          if (!isCurrent()) return;

          const systemPrompt = buildSystemPrompt(book, sources, {
            interruptedSegment: ctx.interruptedSegment,
            readerMemories,
            groupMemories,
            verseRefs,
            customPrompt: ctx.customPrompt,
          });

          let sentenceBuf = "";
          let segIndex = 0;
          let ttsError: unknown = null;
          let ttsQueue = Promise.resolve();

          const enqueueSegment = (segmentText: string) => {
            const clean = segmentText.trim();
            if (!clean || !isCurrent()) return;
            segIndex += 1;
            const segment: SpokenSegment = {
              segmentId: `seg-${segIndex}`,
              text: clean,
              ...(defaultEvidenceIds ? { evidenceIds: defaultEvidenceIds } : {}),
            };
            ttsQueue = ttsQueue
              .then(async () => {
                if (!isCurrent()) return;
                sendEvent({ type: "reply.segment", replyId, segment });
                await providers.synthesizeSegment(segment.text, activeApiKey, {
                  signal: abort.signal,
                  voice: ctx.voice,
                  onAudio: (pcm) => {
                    if (isCurrent()) sendBinary(pcm);
                  },
                });
                if (!isCurrent()) return;
                sendEvent({ type: "reply.segment_end", replyId, segmentId: segment.segmentId });
              })
              .catch((err) => {
                if (!ttsError) {
                  ttsError = err;
                  failedWithTtsError = true;
                  abort.abort();
                }
              });
          };

          await providers.streamChat(
            {
              systemPrompt,
              messages: nextMessages,
              signal: abort.signal,
              apiKey: activeApiKey,
            },
            (delta) => {
              if (!isCurrent()) return;
              assembledText += delta;
              sentenceBuf += delta;
              let extracted = extractCompleteSentence(sentenceBuf);
              while (extracted) {
                enqueueSegment(extracted.sentence);
                sentenceBuf = extracted.rest;
                extracted = extractCompleteSentence(sentenceBuf);
              }
            }
          ).catch((err) => {
            if (ttsError) return;
            throw err;
          });

          if (ttsError) throw ttsError;
          if (!isCurrent()) return;
          if (sentenceBuf.trim()) {
            const tailSegments = splitSpokenSegments(sentenceBuf, defaultEvidenceIds);
            for (const seg of tailSegments) enqueueSegment(seg.text);
          }

          await ttsQueue;
          if (ttsError) throw ttsError;
          if (!isCurrent()) return;
          grounding = verifyReply(assembledText, sources, book.source === "upload");
        }

        if (!isCurrent()) return;
        activeReplyId = null;
        activeReplyAbort = null;
        sendEvent({
          type: "reply.complete",
          replyId,
          interrupted: false,
          ...(grounding ? { grounding } : {}),
        });
        sendEvent({ type: "session.state", state: "ready" });
      } catch (error) {
        if (activeReplyId !== replyId) return;
        const isConfigError =
          error instanceof Error && error.message.startsWith("TTS_CONFIG_ERROR:");
        if (abort.signal.aborted && !isConfigError && !failedWithTtsError) return;
        logMemoryError("voice-reply", error);
        activeReplyId = null;
        activeReplyAbort = null;
        const configDetail = isConfigError
          ? error.message.slice("TTS_CONFIG_ERROR:".length).trim()
          : "";
        sendEvent({
          type: "error",
          code: isConfigError ? "TTS_CONFIG_ERROR" : "REPLY_ERROR",
          message: isConfigError
            ? configDetail || "Voice model or speaker rejected by Sarvam. Check your Voice settings and try again."
            : "Unable to complete spoken reply. You can retry or keep typing.",
          replyId,
        });
        sendEvent({ type: "session.state", state: "ready" });
      }
    };

    ws.on("message", (data, isBinary) => {
      if (closed) return;
      resetIdleTimer();

      if (isBinary) {
        const chunk = rawDataToBuffer(data);
        if (chunk.length > maxAudioFrameBytes) {
          sendEvent({
            type: "error",
            code: "FRAME_TOO_LARGE",
            message: "Audio frame exceeded 500 ms limit.",
          });
          ws.close(1009, "Frame too large");
          cleanup();
          return;
        }
        if (activeStt && !turnEndSent) {
          activeStt.sendAudio(chunk);
        }
        return;
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawDataToBuffer(data).toString("utf8"));
      } catch {
        sendEvent({ type: "error", code: "BAD_JSON", message: "Invalid voice event JSON." });
        return;
      }

      const parsed = clientEventSchema.safeParse(rawJson);
      if (!parsed.success) {
        sendEvent({ type: "error", code: "INVALID_EVENT", message: "Invalid voice event payload." });
        return;
      }

      const event = parsed.data;
      if (event.type === "segment.played") {
        return;
      }

      if (event.type === "reply.stop") {
        if (activeReplyId && event.replyId === activeReplyId) {
          stopActiveReply(true);
        }
        return;
      }

      if (event.type === "turn.start") {
        if (!checkRateLimit()) return;
        if (activeReplyId) stopActiveReply(true);
        clearTurn();

        const resolvedVoice = event.voice
          ? resolveVoiceSettings(event.voice)
          : { ...DEFAULT_VOICE_SETTINGS };
        const ctx: TurnContext = {
          turnId: event.turnId,
          mode: event.mode ?? "debate",
          groupCode: event.groupCode,
          useMemory: event.useMemory,
          messages: event.messages ?? [],
          interruptedSegment: event.interruptedSegment,
          voice: resolvedVoice,
          customPrompt: event.customPrompt,
        };
        activeTurn = ctx;
        turnEndSent = false;
        sendEvent({ type: "session.state", state: "listening" });

        activeStt = providers.openStt(
          {
            languageCode: event.voice?.languageCode ?? event.language ?? resolvedVoice.languageCode,
            keyterms: defaultKeyterms(book),
            apiKey: resolveSarvamKey(owner, config.sarvamApiKey),
          },
          {
            onPartial(text) {
              if (activeTurn?.turnId !== ctx.turnId) return;
              sendEvent({ type: "transcript.partial", turnId: ctx.turnId, text });
            },
            onFinal(text) {
              if (activeTurn?.turnId !== ctx.turnId) return;
              clearTurn();
              const clean = text.trim();
              if (!clean) {
                sendEvent({
                  type: "error",
                  code: "EMPTY_TRANSCRIPT",
                  message: "Didn't catch any speech. Try again or type your reply.",
                  turnId: ctx.turnId,
                });
                sendEvent({ type: "session.state", state: "ready" });
                return;
              }
              sendEvent({ type: "transcript.final", turnId: ctx.turnId, text: clean });
              void runReply(ctx, clean);
            },
            onError(code, message) {
              if (activeTurn?.turnId !== ctx.turnId) return;
              clearTurn();
              sendEvent({ type: "error", code, message, turnId: ctx.turnId });
              sendEvent({ type: "session.state", state: "ready" });
            },
          }
        );

        utteranceTimer = setTimeout(() => {
          if (activeTurn?.turnId === ctx.turnId && activeStt && !turnEndSent) {
            turnEndSent = true;
            sendEvent({ type: "session.state", state: "finalizing" });
            activeStt.endSpeech();
          }
        }, MAX_UTTERANCE_MS);
        utteranceTimer.unref?.();
        return;
      }

      if (event.type === "turn.end") {
        if (!activeTurn || activeTurn.turnId !== event.turnId || turnEndSent) return;
        turnEndSent = true;
        if (utteranceTimer) {
          clearTimeout(utteranceTimer);
          utteranceTimer = undefined;
        }
        sendEvent({ type: "session.state", state: "finalizing" });
        activeStt?.endSpeech();
        return;
      }

      if (event.type === "turn.text") {
        if (!checkRateLimit()) return;
        if (activeReplyId) stopActiveReply(true);
        clearTurn();
        const ctx: TurnContext = {
          turnId: event.turnId,
          mode: event.mode ?? "debate",
          groupCode: event.groupCode,
          useMemory: event.useMemory,
          messages: event.messages ?? [],
          interruptedSegment: event.interruptedSegment,
          voice: event.voice ? resolveVoiceSettings(event.voice) : { ...DEFAULT_VOICE_SETTINGS },
          customPrompt: event.customPrompt,
        };
        sendEvent({ type: "transcript.final", turnId: ctx.turnId, text: event.text });
        void runReply(ctx, event.text);
      }
    });

    ws.on("close", cleanup);
    ws.on("error", cleanup);
  }

  server.on("upgrade", onUpgrade);

  return {
    async closeAll() {
      server.off("upgrade", onUpgrade);
      for (const close of [...sessions]) {
        close();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
