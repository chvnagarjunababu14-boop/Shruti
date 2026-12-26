import express from "express";
import multer from "multer";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  RESEARCH_UPLOAD_SECTION,
  RESPONSE_PROMPT_MAX_LENGTH,
  UPLOAD_SECTION_NAME_LIMIT,
} from "@book-tale/shared";
import { fileURLToPath } from "node:url";
import { books } from "./books.js";
import { debate, generateDigest, recap, mode } from "./debate.js";
import {
  GroupMemoryError,
  deriveGroupBankId,
  deriveGroupHash,
  recallReaderMemory,
  recallGroupMemory,
  reflectReaderJourney,
  logMemoryError,
  type GroupMemoryItem,
  type ReaderMemory,
} from "./memory.js";
import type { AppConfig } from "./config.js";
import { createNoopJournalStore, type JournalStore } from "./journalStore.js";
import { createNoopProgressStore, type ProgressStore } from "./progressStore.js";
import type { createMemoryWorkflow } from "./memoryWorkflow.js";
import { createUpload, deleteUpload, getUpload, getUploadCover, getUploadPages, getUploadPdf, listUploads, selectPassages, updateUploadSection, updateUploadStructure, UploadError } from "./uploads.js";
import { fetchVisvarupaVerses } from "./visvarupa.js";
import { resolveVoiceSettings, VOICE_OPTIONS, voiceSettingsSchema } from "./voiceCatalog.js";
import { chunkTextForPro } from "./voiceGateway.js";
import { clearSarvamKey, getSarvamKeyStatus, hasSessionSarvamKey, resolveSarvamKey, setSarvamKey } from "./userKeys.js";
import {
  ACCESS_COOKIE,
  AuthError,
  LEGACY_OWNER_COOKIE,
  changePasswordSchema,
  changeUsernameSchema,
  clearAuthCookies,
  loginSchema,
  parseCookieValue,
  registerSchema,
  setAuthCookies,
  type AuthService,
} from "./auth.js";
import { applyProEmotionTags } from "./emotionTags.js";
import { TranslateError, translateRequestSchema, translateText } from "./translate.js";

export function createApp(
  config: AppConfig,
  workflow: ReturnType<typeof createMemoryWorkflow>,
  options: {
    voiceReady?: boolean;
    journalStore?: JournalStore;
    progressStore?: ProgressStore;
    dbReady?: boolean;
    authService?: AuthService;
  } = {}
) {
const memoryAdapter = workflow.adapter;
const voiceReady = Boolean(options.voiceReady);
const journalStore = options.journalStore ?? createNoopJournalStore();
const progressStore = options.progressStore ?? createNoopProgressStore();
const dbReady = Boolean(options.dbReady);
const authService = options.authService;
const authEnabled = Boolean(authService?.enabled);
const app = express();
if (config.trustProxy) {
  app.set("trust proxy", 1);
}
app.use(express.json({ limit: "128kb" }));

const rateBuckets = new Map<string, number[]>();
function rateLimit(maxPerMinute: number, bucketName: string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = `${bucketName}:${res.locals.owner || req.ip || "anon"}`;
    const now = Date.now();
    const recent = (rateBuckets.get(key) ?? []).filter((ts) => now - ts < 60_000);
    if (recent.length >= maxPerMinute) {
      res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
      return;
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    next();
  };
}
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!authEnabled) {
    const existing = parseCookieValue(req.headers.cookie, LEGACY_OWNER_COOKIE);
    const valid = existing && /^[a-f0-9]{64}$/.test(existing) ? existing : null;
    res.locals.owner = valid || randomBytes(32).toString("hex");
    if (!valid) res.cookie(LEGACY_OWNER_COOKIE, res.locals.owner, { httpOnly: true, sameSite: "strict", secure: req.secure, maxAge: 365 * 24 * 60 * 60 * 1000 });
    next();
    return;
  }

  // Public auth/health/catalog-option endpoints do not require an active session.
  const isPublic =
    req.path === "/health" ||
    req.path === "/catalog" ||
    req.path === "/voice/options" ||
    req.path === "/auth/me" ||
    req.path === "/auth/login" ||
    req.path === "/auth/register" ||
    req.path === "/auth/logout";
  if (isPublic) {
    next();
    return;
  }

  void authService!
    .resolveFromRequest(req, res)
    .then((user) => {
      if (!user) {
        res.status(401).json({ error: "Please sign in to continue." });
        return;
      }
      res.locals.owner = user.id;
      res.locals.user = user;
      next();
    })
    .catch((error) => {
      logMemoryError("auth-session", error);
      res.status(503).json({ error: "Authentication service is temporarily unavailable." });
    });
});
app.get("/api/health", (_req, res) =>
  res.json({ status: "ok", mode, memoryMode: config.hindsightMode, voiceReady, dbReady, authEnabled })
);
app.get("/api/auth/me", async (req, res) => {
  if (!authEnabled || !authService) {
    res.json({ authenticated: false, user: null, authEnabled: false });
    return;
  }
  try {
    const user = await authService.resolveFromRequest(req, res);
    res.json({ authenticated: Boolean(user), user, authEnabled: true });
  } catch (error) {
    logMemoryError("auth-me", error);
    res.status(503).json({ error: "Authentication service is temporarily unavailable." });
  }
});
app.post("/api/auth/register", rateLimitByIp(10, "auth-register"), async (req, res) => {
  if (!authEnabled || !authService) {
    res.status(503).json({ error: "User accounts are not enabled on this server." });
    return;
  }
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Invalid registration details." });
    return;
  }
  const legacyCookie = parseCookieValue(req.headers.cookie, LEGACY_OWNER_COOKIE);
  const anonymousOwner = legacyCookie && /^[a-f0-9]{64}$/.test(legacyCookie) ? legacyCookie : null;
  try {
    const result = await authService.register({
      username: parsed.data.username,
      password: parsed.data.password,
      claimExistingData: Boolean(parsed.data.claimExistingData),
      anonymousOwner,
    });
    const secure = config.isProduction || Boolean(req.secure);
    setAuthCookies(res, result.tokens, secure);
    // Always clear the legacy anonymous cookie after registration so a later user on this device cannot claim it.
    if (anonymousOwner) {
      res.clearCookie(LEGACY_OWNER_COOKIE, { httpOnly: true, sameSite: "strict", secure });
    }
    res.status(201).json({
      user: result.user,
      ...(result.claimed ? { claimed: result.claimed } : {}),
    });
  } catch (error) {
    if (error instanceof AuthError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    logMemoryError("auth-register", error);
    res.status(500).json({ error: "Could not create your account right now." });
  }
});
app.post("/api/auth/login", rateLimitByIp(15, "auth-login"), async (req, res) => {
  if (!authEnabled || !authService) {
    res.status(503).json({ error: "User accounts are not enabled on this server." });
    return;
  }
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Enter your username and password." });
    return;
  }
  try {
    const result = await authService.login(parsed.data.username, parsed.data.password);
    setAuthCookies(res, result.tokens, config.isProduction || Boolean(req.secure));
    res.json({ user: result.user });
  } catch (error) {
    if (error instanceof AuthError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    logMemoryError("auth-login", error);
    res.status(500).json({ error: "Could not sign in right now." });
  }
});
app.post("/api/auth/logout", async (req, res) => {
  const accessToken = parseCookieValue(req.headers.cookie, ACCESS_COOKIE);
  if (authService) {
    try {
      const user = await authService.resolveFromRequest(req);
      if (user) clearSarvamKey(user.id);
    } catch {
      // Proceed with logout even if lookup fails.
    }
    await authService.logout(accessToken);
  }
  clearAuthCookies(res, config.isProduction || Boolean(req.secure));
  res.json({ ok: true });
});
app.get("/api/profile", async (_req, res) => {
  if (!authEnabled || !authService || !res.locals.user) {
    res.status(401).json({ error: "Please sign in to view your profile." });
    return;
  }
  const user = res.locals.user as { id: string; username: string };
  const [meta, uploads, journalEntries, progressRows] = await Promise.all([
    authService.getProfileMeta(user.id),
    listUploads(user.id),
    journalStore.list(user.id),
    progressStore.list ? progressStore.list(user.id) : Promise.resolve([]),
  ]);

  const byId = new Map<string, { title: string; author: string; source: "sample" | "upload" }>();
  for (const b of books) byId.set(b.id, { title: b.title, author: b.author, source: "sample" });
  for (const u of uploads) byId.set(u.id, { title: u.title, author: u.author, source: "upload" });

  const enriched = progressRows.map((row) => {
    const info = byId.get(row.bookId);
    return {
      bookId: row.bookId,
      title: info?.title ?? "Uploaded book",
      author: info?.author ?? "Unknown author",
      source: info?.source ?? ("upload" as const),
      currentPage: row.currentPage,
      totalPages: row.totalPages,
      completed: row.completed,
      updatedAt: row.updatedAt,
    };
  });

  const completedBooks = enriched.filter((item) => item.completed);
  const inProgressBooks = enriched.filter((item) => !item.completed && item.currentPage >= 1);
  const totalPagesRead = enriched.reduce((sum, item) => sum + item.currentPage, 0);

  res.json({
    user,
    memberSince: meta.createdAt,
    stats: {
      booksCompleted: completedBooks.length,
      booksInProgress: inProgressBooks.length,
      uploadedBooks: uploads.length,
      savedDebates: journalEntries.length,
      totalPagesRead,
    },
    completedBooks,
    inProgressBooks,
  });
});
app.patch("/api/profile/username", rateLimit(10, "profile-username"), async (req, res) => {
  if (!authEnabled || !authService || !res.locals.user) {
    res.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  const parsed = changeUsernameSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Enter a valid username." });
    return;
  }
  const accessToken = parseCookieValue(req.headers.cookie, ACCESS_COOKIE);
  try {
    const updated = await authService.changeUsername(
      res.locals.user as { id: string; username: string },
      parsed.data.username,
      accessToken
    );
    res.json({ user: updated });
  } catch (error) {
    if (error instanceof AuthError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    logMemoryError("profile-username", error);
    res.status(500).json({ error: "Could not update username right now." });
  }
});
app.post("/api/profile/password", rateLimit(10, "profile-password"), async (req, res) => {
  if (!authEnabled || !authService || !res.locals.user) {
    res.status(401).json({ error: "Please sign in to continue." });
    return;
  }
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Enter valid passwords." });
    return;
  }
  try {
    const result = await authService.changePassword(
      res.locals.user as { id: string; username: string },
      parsed.data.currentPassword,
      parsed.data.newPassword
    );
    setAuthCookies(res, result.tokens, config.isProduction || Boolean(req.secure));
    res.json({ ok: true });
  } catch (error) {
    if (error instanceof AuthError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    logMemoryError("profile-password", error);
    res.status(500).json({ error: "Could not update password right now." });
  }
});
app.get("/api/voice/options", (_req, res) => res.json(VOICE_OPTIONS));

function rateLimitByIp(maxPerMinute: number, bucketName: string) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = `${bucketName}:ip:${req.ip || "anon"}`;
    const now = Date.now();
    const recent = (rateBuckets.get(key) ?? []).filter((ts) => now - ts < 60_000);
    if (recent.length >= maxPerMinute) {
      res.status(429).json({ error: "Too many requests. Please wait a moment and try again." });
      return;
    }
    recent.push(now);
    rateBuckets.set(key, recent);
    next();
  };
}

const PREVIEW_CACHE_MAX = 40;
const previewAudioCache = new Map<string, Buffer>();
const previewRequestSchema = z.object({
  voice: voiceSettingsSchema.optional(),
  text: z.string().trim().min(1).max(140).optional(),
});

function defaultPreviewText(languageCode: string): string {
  switch (languageCode) {
    case "hi-IN":
      return "नमस्ते! आज हम किस किताब पर बहस करें?";
    case "bn-IN":
      return "নমস্কার! আজ আমরা কোন বই নিয়ে আলোচনা করব?";
    case "ta-IN":
      return "வணக்கம்! இன்று எந்தப் புத்தகத்தைப் பற்றி விவாதிக்கலாம்?";
    case "te-IN":
      return "నమస్కారం! ఈరోజు మనం ఏ పుస్తకం గురించి చర్చిద్దాం?";
    case "mr-IN":
      return "नमस्कार! आज आपण कोणत्या पुस्तकावर चर्चा करायची?";
    case "gu-IN":
      return "નમસ્તે! આજે આપણે કયા પુસ્તક પર ચર્ચા કરીશું?";
    case "kn-IN":
      return "ನಮಸ್ಕಾರ! ಇಂದು ನಾವು ಯಾವ ಪುಸ್ತಕದ ಬಗ್ಗೆ ಚರ್ಚಿಸೋಣ?";
    case "ml-IN":
      return "നമസ്കാരം! ഇന്ന് നമുക്ക് ഏത് പുസ്തകത്തെക്കുറിച്ച് ചർച്ച ചെയ്യാം?";
    case "pa-IN":
      return "ਸਤ ਸ੍ਰੀ ਅਕਾਲ! ਅੱਜ ਅਸੀਂ ਕਿਸ ਕਿਤਾਬ 'ਤੇ ਚਰਚਾ ਕਰੀਏ?";
    case "od-IN":
      return "ନମସ୍କାର! ଆଜି ଆମେ କେଉଁ ବହି ବିଷୟରେ ଆଲୋଚନା କରିବା?";
    default:
      return "Hello! Which claim from this book would you like to challenge today?";
  }
}

app.post("/api/voice/preview", rateLimitByIp(15, "voice-preview"), async (req, res) => {
  const parsed = previewRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid voice preview settings." });
    return;
  }
  const voice = resolveVoiceSettings(parsed.data.voice);
  const sampleText = parsed.data.text ?? defaultPreviewText(voice.languageCode);
  const apiKey = resolveSarvamKey(res.locals.owner, config.sarvamApiKey);
  const useSharedCache = !hasSessionSarvamKey(res.locals.owner);

  if (config.sarvamMode !== "live" || !apiKey) {
    res.status(422).json({ error: "Add a Sarvam API key or enable live mode to preview voices." });
    return;
  }

  const cacheKey = JSON.stringify([
    voice.ttsModel,
    voice.speaker,
    voice.languageCode,
    voice.pace,
    voice.pitch,
    voice.loudness,
    voice.ttsModel === "bulbul:v4-pro" ? null : voice.temperature,
    sampleText,
  ]);
  if (useSharedCache) {
    const cached = previewAudioCache.get(cacheKey);
    if (cached) {
      // Refresh LRU position on hit.
      previewAudioCache.delete(cacheKey);
      previewAudioCache.set(cacheKey, cached);
      res.setHeader("Content-Type", "audio/mpeg");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.send(cached);
      return;
    }
  }

  await withRequestSignal(res, async signal => {
    try {
      const timeoutSignal = AbortSignal.timeout(voice.ttsModel === "bulbul:v4-pro" ? 90_000 : 25_000);
      const upstream = await fetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-subscription-key": apiKey,
        },
        signal: AbortSignal.any([timeoutSignal, signal]),
        body: JSON.stringify({
          text: sampleText,
          language_code: voice.languageCode,
          model: voice.ttsModel,
          speaker: voice.speaker,
          pace: voice.pace,
          pitch: voice.pitch,
          loudness: voice.loudness,
          ...(voice.ttsModel === "bulbul:v4-pro" ? {} : { temperature: voice.temperature }),
          output_audio_codec: "mp3",
          speech_sample_rate: 22050,
        }),
      });
      if (!upstream.ok) {
        if (upstream.status === 401 || upstream.status === 403) {
          res.status(upstream.status).json({ error: "Sarvam rejected this API key for voice preview." });
          return;
        }
        if (upstream.status === 422) {
          res.status(422).json({ error: "This voice model is not enabled on your Sarvam account." });
          return;
        }
        if (upstream.status === 400) {
          res.status(400).json({ error: "Sarvam rejected this speaker or language combination." });
          return;
        }
        res.status(502).json({ error: "Unable to preview voice right now." });
        return;
      }
      const data = (await upstream.json()) as { audios?: unknown[] };
      const b64 = data.audios?.[0];
      if (typeof b64 !== "string" || !b64.trim()) {
        res.status(502).json({ error: "Preview returned empty audio." });
        return;
      }
      const audioBuffer = Buffer.from(b64, "base64");
      if (useSharedCache) {
        if (previewAudioCache.has(cacheKey)) {
          previewAudioCache.delete(cacheKey);
        } else if (previewAudioCache.size >= PREVIEW_CACHE_MAX) {
          const oldest = previewAudioCache.keys().next().value;
          if (oldest !== undefined) previewAudioCache.delete(oldest);
        }
        previewAudioCache.set(cacheKey, audioBuffer);
      }
      if (!res.destroyed) {
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Cache-Control", "private, max-age=3600");
        res.send(audioBuffer);
      }
    } catch (error) {
      if (signal.aborted || res.destroyed) return;
      logMemoryError("voice-preview", error);
      res.status(502).json({ error: "Unable to preview voice right now." });
    }
  });
});

const SPEAK_CACHE_MAX = 40;
const speakAudioCache = new Map<string, string[]>();
const speakRequestSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  voice: voiceSettingsSchema.optional(),
  mood: z
    .enum([
      "suspense",
      "solemn",
      "contemplative",
      "warm",
      "intimate",
      "lively",
      "scholarly",
      "devotional",
    ])
    .optional(),
});

app.post("/api/voice/speak", rateLimitByIp(20, "voice-speak"), async (req, res) => {
  const parsed = speakRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid text (1–2000 chars) and voice settings." });
    return;
  }
  const voice = resolveVoiceSettings(parsed.data.voice);
  const apiKey = resolveSarvamKey(res.locals.owner, config.sarvamApiKey);
  const useSharedCache = !hasSessionSarvamKey(res.locals.owner);

  if (config.sarvamMode !== "live" || !apiKey) {
    res.status(422).json({ error: "Add a Sarvam API key or enable live mode to narrate replies." });
    return;
  }

  const cacheKey = JSON.stringify([
    voice.ttsModel,
    voice.speaker,
    voice.languageCode,
    voice.pace,
    voice.pitch,
    voice.loudness,
    voice.ttsModel === "bulbul:v4-pro" ? parsed.data.mood ?? null : voice.temperature,
    parsed.data.text,
  ]);
  if (useSharedCache) {
    const cached = speakAudioCache.get(cacheKey);
    if (cached) {
      speakAudioCache.delete(cacheKey);
      speakAudioCache.set(cacheKey, cached);
      res.json({ format: "audio/mpeg", chunks: cached });
      return;
    }
  }

  const textChunks =
    voice.ttsModel === "bulbul:v4-pro"
      ? chunkTextForPro(parsed.data.text, 480)
      : [parsed.data.text];

  await withRequestSignal(res, async signal => {
    try {
      const aggregateDeadline = AbortSignal.timeout(voice.ttsModel === "bulbul:v4-pro" ? 120_000 : 35_000);
      const audios: string[] = [];
      for (const chunk of textChunks) {
        signal.throwIfAborted();
        aggregateDeadline.throwIfAborted();
        const ttsText = applyProEmotionTags(chunk, voice.ttsModel, parsed.data.mood);
        const upstream = await fetch("https://api.sarvam.ai/text-to-speech", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "api-subscription-key": apiKey,
          },
          signal: AbortSignal.any([
            AbortSignal.timeout(voice.ttsModel === "bulbul:v4-pro" ? 90_000 : 25_000),
            aggregateDeadline,
            signal,
          ]),
          body: JSON.stringify({
            text: ttsText,
            language_code: voice.languageCode,
            model: voice.ttsModel,
            speaker: voice.speaker,
            pace: voice.pace,
            pitch: voice.pitch,
            loudness: voice.loudness,
            ...(voice.ttsModel === "bulbul:v4-pro" ? {} : { temperature: voice.temperature }),
            output_audio_codec: "mp3",
            speech_sample_rate: 22050,
          }),
        });
        if (!upstream.ok) {
          if (upstream.status === 401 || upstream.status === 403) {
            res.status(upstream.status).json({ error: "Sarvam rejected this API key for narration." });
            return;
          }
          if (upstream.status === 422) {
            res.status(422).json({ error: "This voice model is not enabled on your Sarvam account." });
            return;
          }
          if (upstream.status === 400) {
            res.status(400).json({ error: "Sarvam rejected this speaker or language combination." });
            return;
          }
          res.status(502).json({ error: "Unable to narrate this message right now." });
          return;
        }
        const data = (await upstream.json()) as { audios?: unknown[] };
        const b64 = data.audios?.[0];
        if (typeof b64 !== "string" || !b64.trim()) {
          res.status(502).json({ error: "Narration returned empty audio." });
          return;
        }
        audios.push(b64);
      }

      if (useSharedCache && audios.length > 0) {
        if (speakAudioCache.has(cacheKey)) {
          speakAudioCache.delete(cacheKey);
        } else if (speakAudioCache.size >= SPEAK_CACHE_MAX) {
          const oldest = speakAudioCache.keys().next().value;
          if (oldest !== undefined) speakAudioCache.delete(oldest);
        }
        speakAudioCache.set(cacheKey, audios);
      }
      if (!res.destroyed && !signal.aborted) {
        res.json({ format: "audio/mpeg", chunks: audios });
      }
    } catch (error) {
      if (signal.aborted || res.destroyed) return;
      logMemoryError("voice-speak", error);
      res.status(502).json({ error: "Unable to narrate this message right now." });
    }
  });
});
const sarvamKeySchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(8)
    .max(256)
    .regex(/^[\x21-\x7E]+$/, "API key must contain printable ASCII characters with no spaces."),
});
app.get("/api/settings/sarvam-key", (_req, res) => {
  res.json(getSarvamKeyStatus(res.locals.owner, config.sarvamApiKey));
});
app.post("/api/settings/sarvam-key", rateLimitByIp(10, "sarvam-key"), (req, res) => {
  const parsed = sarvamKeySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid Sarvam API key (8–256 ASCII chars, no spaces)." });
    return;
  }
  res.json(setSarvamKey(res.locals.owner, parsed.data.apiKey));
});
app.delete("/api/settings/sarvam-key", rateLimitByIp(15, "sarvam-key-clear"), (_req, res) => {
  res.json(clearSarvamKey(res.locals.owner, config.sarvamApiKey));
});

const journalEntrySchema = z.object({
  id: z.string().trim().min(1).max(128),
  bookId: z.string().trim().min(1).max(160),
  bookTitle: z.string().trim().min(1).max(200),
  bookAuthor: z.string().trim().min(1).max(160),
  bookGenre: z.string().trim().min(1).max(100),
  thesis: z.string().trim().min(1).max(1000),
  savedAt: z.string().datetime(),
  mode: z.enum(["demo", "live"]),
  turnCount: z.number().int().min(1).max(24),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) })).min(1).max(24),
  recapNote: z.string().trim().max(2000).optional(),
});
const journalNoteSchema = z.object({
  recapNote: z.string().trim().max(2000).optional(),
});
app.get("/api/journal", async (_req, res) => {
  const entries = await journalStore.list(res.locals.owner);
  res.json({ entries, persistent: journalStore.persistent });
});
app.post("/api/journal", rateLimit(30, "journal-write"), async (req, res) => {
  if (!journalStore.persistent) {
    res.status(503).json({ error: "Database persistence is not configured." });
    return;
  }
  const parsed = journalEntrySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a valid journal entry." });
    return;
  }
  const saved = await journalStore.upsert(res.locals.owner, parsed.data);
  res.status(201).json(saved);
});
app.patch("/api/journal/:id", rateLimit(30, "journal-write"), async (req, res) => {
  if (!journalStore.persistent) {
    res.status(503).json({ error: "Database persistence is not configured." });
    return;
  }
  const parsed = journalNoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a valid takeaway note." });
    return;
  }
  const id = Array.isArray(req.params.id) ? (req.params.id[0] ?? "") : req.params.id;
  const updated = await journalStore.updateNote(res.locals.owner, id, parsed.data.recapNote);
  if (!updated) {
    res.status(404).json({ error: "Journal entry not found." });
    return;
  }
  res.json(updated);
});
app.delete("/api/journal/:id", rateLimit(30, "journal-write"), async (req, res) => {
  if (!journalStore.persistent) {
    res.status(503).json({ error: "Database persistence is not configured." });
    return;
  }
  const id = Array.isArray(req.params.id) ? (req.params.id[0] ?? "") : req.params.id;
  const deleted = await journalStore.remove(res.locals.owner, id);
  if (!deleted) {
    res.status(404).json({ error: "Journal entry not found." });
    return;
  }
  res.json({ deleted: true, id });
});
app.get("/api/catalog", (_req, res) => res.json(books));
app.get("/api/books", async (_req, res) => res.json([...books, ...await listUploads(res.locals.owner)]));
app.get("/api/books/:id/reading", async (req, res) => {
  const uploaded = await getUpload(res.locals.owner, readBookIdParam(req.params.id));
  if (!uploaded) {
    res.status(404).json({ error: "Uploaded book not found." });
    return;
  }
  const pages = uploaded.pages
    .filter((page) => page.text.trim())
    .map((page) => ({
      title: `PDF page ${page.page}`,
      text: page.text.replace(/\r\n/g, "\n").trim(),
      page: page.page,
    }));
  res.json({ pages, structure: uploaded.book.structure });
});
app.get("/api/books/:id/pdf", async (req, res) => {
  const bookId = readBookIdParam(req.params.id);
  const pdf = await getUploadPdf(res.locals.owner, bookId);
  if (!pdf) {
    res.status(404).json({ error: "Original PDF not available for this book." });
    return;
  }
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=3600");

  const range = req.headers.range;
  if (typeof range === "string" && /^bytes=\d*-\d*$/.test(range)) {
    const [rawStart, rawEnd] = range.slice(6).split("-");
    const start = rawStart ? Number.parseInt(rawStart, 10) : 0;
    const end = rawEnd ? Number.parseInt(rawEnd, 10) : pdf.length - 1;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      start >= pdf.length
    ) {
      res.setHeader("Content-Range", `bytes */${pdf.length}`);
      res.status(416).end();
      return;
    }
    const clampedEnd = Math.min(end, pdf.length - 1);
    res.status(206);
    res.setHeader("Content-Range", `bytes ${start}-${clampedEnd}/${pdf.length}`);
    res.setHeader("Content-Length", String(clampedEnd - start + 1));
    res.send(pdf.subarray(start, clampedEnd + 1));
    return;
  }
  res.setHeader("Content-Length", String(pdf.length));
  res.send(pdf);
});
const readingProgressSchema = z.object({
  currentPage: z.number().int().min(1).max(10_000),
  totalPages: z.number().int().min(1).max(10_000),
  completed: z.boolean().default(false),
});
app.get("/api/books/:id/progress", async (req, res) => {
  const bookId = readBookIdParam(req.params.id);
  const progress = await progressStore.get(res.locals.owner, bookId);
  res.json({ progress, persistent: progressStore.persistent });
});
app.put("/api/books/:id/progress", rateLimit(60, "reading-progress"), async (req, res) => {
  const parsed = readingProgressSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid reading progress values." });
    return;
  }
  const bookId = readBookIdParam(req.params.id);
  const currentPage = Math.min(parsed.data.currentPage, parsed.data.totalPages);
  const saved = await progressStore.save(res.locals.owner, bookId, {
    currentPage,
    totalPages: parsed.data.totalPages,
    completed: parsed.data.completed || currentPage >= parsed.data.totalPages,
  });
  res.json({ progress: saved, persistent: progressStore.persistent });
});
const structureUpdateSchema = z.object({
  storyStartPage: z.number().int().min(1).max(10_000),
  storyEndPage: z.number().int().min(1).max(10_000).optional(),
});
app.patch("/api/books/:id/structure", rateLimit(20, "book-structure"), async (req, res) => {
  const parsed = structureUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid story start/end page numbers." });
    return;
  }
  const bookId = readBookIdParam(req.params.id);
  const updated = await updateUploadStructure(
    res.locals.owner,
    bookId,
    parsed.data.storyStartPage,
    parsed.data.storyEndPage
  );
  if (!updated) {
    res.status(404).json({ error: "Uploaded book not found." });
    return;
  }
  res.json(updated);
});
const uploadSectionSchema = z.object({
  section: z.string()
    .max(256)
    .refine((value) => !/\p{Cc}/u.test(value))
    .transform((value) => value.normalize("NFKC").trim().replace(/\s+/g, " "))
    .pipe(z.string().min(1).max(UPLOAD_SECTION_NAME_LIMIT)
      .refine((value) => !["unfiled", "all uploads"].includes(value.toLowerCase())))
    .nullable(),
});
app.patch("/api/books/:id/upload-section", rateLimit(30, "upload-section"), async (req, res) => {
  const parsed = uploadSectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Choose a section name between 1 and ${UPLOAD_SECTION_NAME_LIMIT} characters. All uploads and Unfiled are reserved names.` });
    return;
  }
  const { section } = parsed.data;
  const label = section?.toLowerCase() === RESEARCH_UPLOAD_SECTION.toLowerCase()
    ? RESEARCH_UPLOAD_SECTION
    : section;
  const updated = await updateUploadSection(res.locals.owner, readBookIdParam(req.params.id), label);
  if (!updated) {
    res.status(404).json({ error: "Uploaded book not found." });
    return;
  }
  res.json(updated);
});
app.get("/api/books/:id/cover", async (req, res) => {
  const cover = await getUploadCover(res.locals.owner, req.params.id);
  if (!cover) {
    res.status(404).json({ error: "Cover not found." });
    return;
  }
  res.setHeader("Content-Type", cover.mime);
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.send(cover.data);
});
app.get("/api/books/:id/pages", async (req, res) => {
  const bookId = readBookIdParam(req.params.id);
  const rawPdfPage = typeof req.query.pdfPage === "string" ? Number.parseInt(req.query.pdfPage, 10) : NaN;
  if (Number.isFinite(rawPdfPage) && rawPdfPage >= 1) {
    const data = await getUploadPages(res.locals.owner, bookId, 1, 1, {
      pdfPage: Math.min(2_147_483_647, rawPdfPage),
    });
    if (!data) {
      res.status(404).json({ error: "Uploaded book pages not found." });
      return;
    }
    res.json(data);
    return;
  }
  const rawPage = Number.parseInt(typeof req.query.page === "string" ? req.query.page : "1", 10);
  const rawLimit = Number.parseInt(typeof req.query.limit === "string" ? req.query.limit : "1", 10);
  const limit = Number.isFinite(rawLimit) ? Math.min(10, Math.max(1, rawLimit)) : 1;
  const requestedPage = Number.isFinite(rawPage) ? Math.min(2_147_483_647, Math.max(1, rawPage)) : 1;
  const data = await getUploadPages(res.locals.owner, bookId, requestedPage, limit);
  if (!data) {
    res.status(404).json({ error: "Uploaded book pages not found." });
    return;
  }
  res.json(data);
});
app.post("/api/translate", rateLimitByIp(20, "translate"), async (req, res) => {
  const parsed = translateRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]?.message;
    res.status(400).json({ error: firstIssue || "Provide valid text and translation settings." });
    return;
  }
  await withRequestSignal(res, async signal => {
    try {
      const result = await translateText(parsed.data, {
        sarvamMode: config.sarvamMode,
        apiKey: resolveSarvamKey(res.locals.owner, config.sarvamApiKey),
        signal,
        useSharedCache: !hasSessionSarvamKey(res.locals.owner),
      });
      if (!res.destroyed && !res.writableEnded && !signal.aborted) {
        res.json(result);
      }
    } catch (error) {
      if (signal.aborted || res.destroyed || res.writableEnded) return;
      if (error instanceof TranslateError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      rethrowOrSend502(error, res, "translate", "Unable to translate right now.");
    }
  });
});
app.delete("/api/books/:id", async (req, res) => {
  const deleted = await deleteUpload(res.locals.owner, req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Uploaded book not found." });
    return;
  }
  res.json({ deleted: true, id: req.params.id });
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0 } });
app.post("/api/books/upload", rateLimit(10, "upload"), upload.single("file"), async (req, res) => {
  if (!req.file) { res.status(400).json({ error: "Select a PDF to upload." }); return; }
  res.status(201).json(await createUpload(res.locals.owner, req.file));
});
const requestSchema = z.object({
  bookId: z.string(),
  useMemory: z.boolean().optional(),
  groupCode: z.string().trim().min(4).max(128).optional(),
  customPrompt: z.string().trim().max(RESPONSE_PROMPT_MAX_LENGTH).optional(),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) })).min(1).max(24),
  interruptedSegment: z.object({
    segmentId: z.string().trim().min(1).max(64),
    text: z.string().trim().min(1).max(500),
    evidenceIds: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
  }).optional(),
}).refine(value => value.messages.every((message, index) => message.role === (index % 2 === 0 ? "user" : "assistant")) && value.messages.at(-1)?.role === "user");
async function resolveBook(owner: string, bookId: string) {
  const uploaded = await getUpload(owner, bookId);
  const book = books.find(item => item.id === bookId) || uploaded?.book;
  return { book, uploaded };
}

function rethrowOrSend502(error: unknown, res: express.Response, context: string, fallbackMessage: string) {
  if (error instanceof GroupMemoryError) throw error;
  if (res.destroyed || res.writableEnded || res.headersSent) return;
  logMemoryError(context, error);
  res.status(502).json({ error: error instanceof Error && context === "debate" ? error.message : fallbackMessage });
}

app.post("/api/debate", rateLimit(30, "debate"), async (req, res) => {
  const parsed = requestSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Provide a book and alternating conversation ending with a user message (maximum 24 messages)." }); return; }
  const { bookId, messages, interruptedSegment } = parsed.data;
  await withRequestSignal(res, async signal => {
    try {
      const { book, uploaded } = await resolveBook(res.locals.owner, bookId);
      if (signal.aborted) return;
      if (!book) { res.status(404).json({ error: "Book not found. Choose a book from your library." }); return; }
      const userOnlyQuery = messages.filter(m => m.role === "user").slice(-3).map(m => m.content).join(" ");
      const sources = uploaded ? selectPassages(uploaded.pages, userOnlyQuery) : [];
      const query = messages.at(-1)!.content;
      const recallEnabled = config.hindsightMode !== "off" && parsed.data.useMemory !== false;
      const [readerMemories, groupMemories, verseRefs] = await Promise.all([
        recallEnabled
          ? recallReaderMemory(res.locals.owner, bookId, query, memoryAdapter, signal)
          : Promise.resolve<ReaderMemory[]>([]),
        recallEnabled && book.source === "sample" && parsed.data.groupCode
          ? recallGroupMemory(parsed.data.groupCode, bookId, query, memoryAdapter, signal)
          : Promise.resolve<GroupMemoryItem[]>([]),
        book.mcpCorpus
          ? fetchVisvarupaVerses(book, query, { signal })
          : Promise.resolve([]),
      ]);
      if (signal.aborted) return;
      const result = await debate(book, messages, sources, {
        interruptedSegment,
        readerMemories,
        groupMemories,
        verseRefs,
        customPrompt: parsed.data.customPrompt,
        signal,
        apiKey: resolveSarvamKey(res.locals.owner, config.sarvamApiKey),
      });
      if (!res.destroyed && !res.writableEnded && !signal.aborted) {
        res.json(result);
      }
    } catch (error) {
      if (signal.aborted) return;
      rethrowOrSend502(error, res, "debate", "Unable to generate reply.");
    }
  });
});
const digestRequestSchema = z.object({
  bookId: z.string().trim().min(1).max(160),
  groupCode: z.string().trim().min(4).max(128).optional(),
  customPrompt: z.string().trim().max(RESPONSE_PROMPT_MAX_LENGTH).optional(),
});
app.post("/api/digest", rateLimit(15, "digest"), async (req, res) => {
  const parsed = digestRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a valid bookId for the digest." });
    return;
  }
  const { bookId } = parsed.data;
  await withRequestSignal(res, async signal => {
    try {
      const { book, uploaded } = await resolveBook(res.locals.owner, bookId);
      if (signal.aborted) return;
      if (!book) {
        res.status(404).json({ error: "Book not found. Choose a book from your library." });
        return;
      }
      const sources = uploaded ? uploaded.pages.slice(0, 5) : [];
      const groupCode = book.source === "sample" ? parsed.data.groupCode : undefined;
      const digest = await digestForRequest(
        book,
        sources,
        signal,
        groupCode,
        resolveSarvamKey(res.locals.owner, config.sarvamApiKey),
        hasSessionSarvamKey(res.locals.owner),
        parsed.data.customPrompt
      );
      if (!res.destroyed && !res.writableEnded && !signal.aborted) res.json(digest);
    } catch (error) {
      if (signal.aborted) return;
      rethrowOrSend502(error, res, "digest", "Unable to generate digest.");
    }
  });
});

const recapRequestSchema = z.object({
  bookId: z.string().trim().min(1).max(160),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) })).min(1).max(24),
}).refine(
  value => value.messages.some(m => m.role === "user") && value.messages.every((m, i) => i === 0 || m.role !== value.messages[i - 1].role),
  "Provide alternating conversation messages including at least one user turn."
);
app.post("/api/recap", rateLimit(15, "recap"), async (req, res) => {
  const parsed = recapRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a bookId and conversation messages for the recap." });
    return;
  }
  const { bookId, messages } = parsed.data;
  await withRequestSignal(res, async signal => {
    try {
      const { book } = await resolveBook(res.locals.owner, bookId);
      if (signal.aborted) return;
      if (!book) {
        res.status(404).json({ error: "Book not found. Choose a book from your library." });
        return;
      }
      const result = await recap(book, messages, {
        mode: config.sarvamMode,
        signal,
        apiKey: resolveSarvamKey(res.locals.owner, config.sarvamApiKey),
      });
      if (!res.destroyed && !res.writableEnded && !signal.aborted) res.json(result);
    } catch (error) {
      if (signal.aborted) return;
      rethrowOrSend502(error, res, "recap", "Unable to generate recap.");
    }
  });
});

const memoryRetainSchema = z.object({
  bookId: z.string().trim().min(1).max(160),
  bookTitle: z.string().trim().min(1).max(200),
  thesis: z.string().trim().min(1).max(1000),
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) })).max(24),
  recapNote: z.string().trim().max(1000).optional(),
});
app.post("/api/memory/retain", rateLimit(20, "memory-retain"), async (req, res) => {
  const parsed = memoryRetainSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide valid debate details to save to memory." });
    return;
  }
  const result = await workflow.save(res.locals.owner, parsed.data, req.get("Idempotency-Key"));
  res.status(202).json(result);
});
app.get("/api/memory/reflect", rateLimit(10, "memory-reflect"), async (_req, res) => {
  await withRequestSignal(res, async signal => {
    const result = await reflectReaderJourney(res.locals.owner, memoryAdapter, signal);
    if (!res.destroyed) res.json(result);
  });
});
app.delete("/api/memory", rateLimit(10, "memory-clear"), async (_req, res) => {
  await workflow.clear(res.locals.owner);
  res.json({ cleared: true });
});

const groupNominateSchema = z.object({
  inviteCode: z.string().trim().min(4).max(128),
  bookId: z.string().trim().min(1).max(160),
  distilledArgument: z.string().trim().min(1).max(280),
  claimId: z.string().trim().min(1).max(64).optional(),
  counterQuestion: z.string().trim().max(200).optional(),
});
app.post("/api/groups/nominate", rateLimit(20, "group-nominate"), async (req, res) => {
  const parsed = groupNominateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide an inviteCode, curated bookId, and distilledArgument." });
    return;
  }
  const item = await workflow.nominate(parsed.data);
  res.status(201).json(item);
});

function readGroupCodeHeader(req: express.Request): string {
  const raw = req.headers["x-group-code"];
  return typeof raw === "string" ? raw.trim() : "";
}
function readBookIdParam(value: string | string[]): string {
  return Array.isArray(value) ? (value[0] ?? "") : value;
}
app.get("/api/groups/:bookId/queue", rateLimit(30, "group-queue"), async (req, res) => {
  const groupCode = readGroupCodeHeader(req);
  const bookId = readBookIdParam(req.params.bookId);
  const items = await workflow.queue(groupCode, bookId);
  res.json({ items });
});

const groupReviewSchema = z.object({
  inviteCode: z.string().trim().min(4).max(128),
  itemId: z.string().trim().min(1).max(64),
  decision: z.enum(["approved", "rejected"]),
});
app.post("/api/groups/:bookId/review", rateLimit(20, "group-review"), async (req, res) => {
  const parsed = groupReviewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide inviteCode, itemId, and decision (approved or rejected)." });
    return;
  }
  const bookId = readBookIdParam(req.params.bookId);
  const updated = await workflow.review(
    parsed.data.inviteCode,
    bookId,
    parsed.data.itemId,
    parsed.data.decision
  );
  res.status(updated.status === "pending" ? 202 : 200).json(updated);
});

app.get("/api/groups/:bookId/digest", rateLimit(15, "group-digest"), async (req, res) => {
  const groupCode = readGroupCodeHeader(req);
  const bookId = readBookIdParam(req.params.bookId);
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(bookId)) {
    throw new GroupMemoryError("Group memory is available only for curated library books, not uploaded PDFs.", 400);
  }
  const book = books.find(item => item.id === bookId);
  if (!book) { res.status(404).json({ error: "Curated book not found." }); return; }
  deriveGroupBankId(groupCode, bookId);
  await withRequestSignal(res, async signal => {
    try {
      const digest = await digestForRequest(
        book,
        [],
        signal,
        groupCode,
        resolveSarvamKey(res.locals.owner, config.sarvamApiKey),
        hasSessionSarvamKey(res.locals.owner)
      );
      if (!res.destroyed && !res.writableEnded && !signal.aborted) res.json(digest);
    } catch (error) {
      if (signal.aborted) return;
      rethrowOrSend502(error, res, "group-digest", "Unable to generate group digest.");
    }
  });
});

async function withRequestSignal<T>(res: express.Response, work: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const onClose = () => { if (!res.writableEnded) controller.abort(); };
  res.on("close", onClose);
  if (res.destroyed) controller.abort();
  try { return await work(controller.signal); } finally { res.off("close", onClose); }
}
async function digestForRequest(
  book: Parameters<typeof generateDigest>[0],
  sources: Parameters<typeof generateDigest>[1],
  signal: AbortSignal,
  groupCode?: string,
  apiKey?: string,
  skipCache = false,
  customPrompt?: string
) {
  signal.throwIfAborted();
  const useGroup = Boolean(groupCode && book.source === "sample" && config.hindsightMode !== "off");
  const groupKey = useGroup ? deriveGroupHash(groupCode!) : undefined;
  const groupRevision = useGroup ? await workflow.groupRevision(groupCode!, book.id) : undefined;
  signal.throwIfAborted();
  return generateDigest(book, sources, {
    mode: config.sarvamMode,
    groupKey,
    groupRevision,
    apiKey,
    skipCache,
    customPrompt,
    resolveGroupTensions: useGroup
      ? () => workflow.groupTensions(groupCode!, book.id, signal)
      : undefined,
    signal,
  });
}

app.use(express.static(fileURLToPath(new URL("../../web/dist", import.meta.url))));
app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (res.headersSent || res.destroyed) return;
  if (error instanceof multer.MulterError) res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "This file is too large. Choose a PDF under 20 MB." : "Upload one PDF at a time." });
  else if (error instanceof UploadError) res.status(422).json({ error: error.message });
  else if (error instanceof GroupMemoryError) res.status(error.status).json({ error: error.message });
  else if (error instanceof SyntaxError || "status" in error) res.status(400).json({ error: "Invalid request body." });
  else { logMemoryError("request", error); res.status(500).json({ error: "We couldn't complete that request. Please try again." }); }
});
return app;
}
