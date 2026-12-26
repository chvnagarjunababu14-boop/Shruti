export interface BookConnection {
  bookId: string;
  theme: string;
}

export type TemplateSource = "curated" | "auto" | "default";

export type BookCollection = "modern" | "classics" | "sacred";

export type VisvarupaCorpus =
  | "mbh"
  | "ram"
  | "veda"
  | "upan"
  | "gita"
  | "devi"
  | "trika"
  | "ashta"
  | "yoga";

export interface BookEvidenceRecord {
  id: string;
  paraphrase: string;
  section: string;
  page?: number;
  url?: string;
  limitNote?: string;
}

export interface BookReferenceLink {
  locus: string;
  label: string;
  url: string;
  excerpt?: string;
}

export interface BookClaim {
  id: string;
  statement: string;
  evidenceIds: string[];
  counterPrompt?: string;
}

export type PageKind = "front-matter" | "story" | "back-matter";

export interface PdfStructure {
  storyStartPage: number;
  storyEndPage: number;
  frontMatterPages: number[];
  backMatterPages: number[];
  confidence: "high" | "medium" | "low";
  reason: string;
  source: "heuristic" | "ai" | "user";
}

export interface ReadingProgress {
  bookId: string;
  currentPage: number;
  totalPages: number;
  completed: boolean;
  updatedAt: string;
}

export type BookEmotionMood =
  | "suspense"
  | "solemn"
  | "contemplative"
  | "warm"
  | "intimate"
  | "lively"
  | "scholarly"
  | "devotional";

export type AmbientBedId =
  | "none"
  | "library-warm"
  | "rain-monsoon"
  | "storm-wind"
  | "forest-breeze"
  | "ocean-waves"
  | "hearth-fire"
  | "tanpura-temple"
  | "spacecraft-hum";

export type SfxCueId =
  | "page-flip"
  | "thunder"
  | "rain-swell"
  | "door-creak"
  | "knock"
  | "footsteps"
  | "fire-crackle"
  | "wave-wash"
  | "temple-bell"
  | "conch-swell"
  | "war-drum"
  | "radio-ping"
  | "wind-gust"
  | "chime-complete"
  | "mic-start"
  | "mic-end";

export interface BookAudioProfile {
  speaker: string;
  proSpeaker?: string;
  narratorLabel?: string;
  pace: number;
  pitch: number;
  loudness: number;
  temperature: number;
  mood: BookEmotionMood;
  ambience: AmbientBedId;
  sfxPalette: SfxCueId[];
  regionalSpeakers?: Partial<Record<VoiceLanguageCode, string>>;
  emotionHint?: string;
}

export const RESEARCH_UPLOAD_SECTION = "Research papers";
export const UPLOAD_SECTION_NAME_LIMIT = 48;
export const RESPONSE_PROMPT_MAX_LENGTH = 400;

export interface Book {
  id: string;
  title: string;
  author: string;
  thesis: string;
  reference: string;
  genre: string;
  source: "sample" | "upload";
  documentKind?: "research-paper" | "novel" | "other";
  uploadSection?: string | null;
  collection?: BookCollection;
  mcpCorpus?: VisvarupaCorpus;
  coverIndex?: number;
  coverUrl?: string;
  pageCount?: number;
  createdAt?: string;
  connections?: BookConnection[];
  starterPrompts?: string[];
  templateSource?: TemplateSource;
  edition?: string;
  cardVersion?: string;
  keyterms?: string[];
  claims?: BookClaim[];
  evidence?: BookEvidenceRecord[];
  structure?: PdfStructure;
  hasPdfBinary?: boolean;
  audioProfile?: BookAudioProfile;
}

export interface Message {
  role: "user" | "assistant";
  content: string;
}

export interface SourcePassage {
  page: number;
  text: string;
}

export type GroundingStatus =
  | "grounded"
  | "unverified_citations"
  | "insufficient_evidence"
  | "no_source_pdf";

export interface CitationCheck {
  citedPages: number[];
  verifiedPages: number[];
  unverifiedPages: number[];
  flaggedQuotes: string[];
  insufficientEvidence: boolean;
  sycophancyFlags: string[];
  status: GroundingStatus;
}

export interface DebateRequest {
  bookId: string;
  messages: Message[];
  interruptedSegment?: SpokenSegment;
  useMemory?: boolean;
  groupCode?: string;
  customPrompt?: string;
}

export interface DebateResponse {
  message: Message;
  mode: "demo" | "live";
  sources: SourcePassage[];
  grounding?: CitationCheck;
  recalledMemories?: ReaderMemory[];
  groupMemories?: GroupMemoryItem[];
  verseRefs?: BookReferenceLink[];
}

export interface AuthUser {
  id: string;
  username: string;
}

export interface AuthSessionResponse {
  authenticated: boolean;
  user: AuthUser | null;
  authEnabled: boolean;
}

export interface ProfileBookProgressItem {
  bookId: string;
  title: string;
  author: string;
  source: "sample" | "upload";
  currentPage: number;
  totalPages: number;
  completed: boolean;
  updatedAt: string;
}

export interface ProfileStatsResponse {
  user: AuthUser;
  memberSince: string | null;
  stats: {
    booksCompleted: number;
    booksInProgress: number;
    uploadedBooks: number;
    savedDebates: number;
    totalPagesRead: number;
  };
  completedBooks: ProfileBookProgressItem[];
  inProgressBooks: ProfileBookProgressItem[];
}

export interface HealthResponse {
  status: "ok";
  mode: "demo" | "live";
  voiceReady: boolean;
  memoryMode?: MemoryMode;
  dbReady?: boolean;
  authEnabled?: boolean;
}

export interface JournalEntry {
  id: string;
  bookId: string;
  bookTitle: string;
  bookAuthor: string;
  bookGenre: string;
  thesis: string;
  savedAt: string;
  mode: "demo" | "live";
  turnCount: number;
  messages: Message[];
  recapNote?: string;
}

/**
 * Day 2 draft contracts — additive only so existing HTTP debate & UI callers
 * remain unaffected while the team aligns on voice integration.
 */
export interface SpokenSegment {
  segmentId: string;
  text: string;
  evidenceIds?: string[];
}

export type VoiceSessionState =
  | "ready"
  | "listening"
  | "finalizing"
  | "responding"
  | "error";

export type TurnMode = "debate" | "narration" | "digest";

export type TtsModel = "bulbul:v4-flash" | "bulbul:v4-pro" | "bulbul:v3";

export type VoiceLanguageCode =
  | "en-IN"
  | "hi-IN"
  | "bn-IN"
  | "gu-IN"
  | "kn-IN"
  | "ml-IN"
  | "mr-IN"
  | "od-IN"
  | "pa-IN"
  | "ta-IN"
  | "te-IN";

export interface VoiceSettings {
  ttsModel: TtsModel;
  speaker: string;
  languageCode: VoiceLanguageCode;
  pace: number;
  pitch: number;
  loudness: number;
  temperature: number;
}

export interface VoiceSpeakerOption {
  id: string;
  label: string;
  style?: string;
  languageTag?: string;
}

export interface VoiceModelOption {
  id: TtsModel;
  label: string;
  defaultSpeaker: string;
  supportsCustomSpeaker: boolean;
  supportsTemperature?: boolean;
  transportNote?: string;
  speakers: VoiceSpeakerOption[];
}

export interface VoiceOptionsResponse {
  defaults: VoiceSettings;
  models: VoiceModelOption[];
  languages: { code: VoiceLanguageCode; label: string }[];
  ranges: {
    pace: { min: number; max: number; step: number };
    pitch: { min: number; max: number; step: number };
    loudness: { min: number; max: number; step: number };
    temperature: { min: number; max: number; step: number };
  };
}

export type VoiceClientEvent =
  | {
      type: "turn.start";
      turnId: string;
      language?: string;
      mode?: TurnMode;
      groupCode?: string;
      useMemory?: boolean;
      messages?: Message[];
      interruptedSegment?: SpokenSegment;
      voice?: VoiceSettings;
      customPrompt?: string;
    }
  | { type: "turn.end"; turnId: string }
  | {
      type: "turn.text";
      turnId: string;
      text: string;
      mode?: TurnMode;
      groupCode?: string;
      useMemory?: boolean;
      messages?: Message[];
      interruptedSegment?: SpokenSegment;
      voice?: VoiceSettings;
      customPrompt?: string;
    }
  | { type: "reply.stop"; replyId: string }
  | { type: "segment.played"; replyId: string; segmentId: string };

export type VoiceServerEvent =
  | { type: "session.state"; state: VoiceSessionState }
  | { type: "transcript.partial"; turnId: string; text: string }
  | { type: "transcript.final"; turnId: string; text: string }
  | {
      type: "reply.segment";
      replyId: string;
      segment: SpokenSegment;
      resolvedEvidence?: BookEvidenceRecord[];
    }
  | { type: "reply.segment_end"; replyId: string; segmentId: string }
  | {
      type: "reply.complete";
      replyId: string;
      interrupted: boolean;
      incomplete?: boolean;
      grounding?: CitationCheck;
    }
  | { type: "error"; code: string; message: string; turnId?: string; replyId?: string };

export interface DigestRequest {
  bookId: string;
  groupCode?: string;
  customPrompt?: string;
}

export interface DigestResponse {
  bookId: string;
  mode: "demo" | "live";
  script: string;
  segments: SpokenSegment[];
  sources: SourcePassage[];
  grounding?: CitationCheck;
  cached?: boolean;
}

export interface RecapRequest {
  bookId: string;
  messages: Message[];
}

export interface RecapResponse {
  readerPosition: string;
  strongestCounterargument: string;
  openQuestion: string;
  mode: "demo" | "live";
}

export type MemoryMode = "off" | "demo" | "live";

export interface ReaderMemory {
  id?: string;
  bookId?: string;
  bookTitle?: string;
  text: string;
}

export interface MemoryReflectionResponse {
  mode: MemoryMode;
  text: string;
  memoryCount: number;
  generatedAt: string;
}

export interface MemoryRetainRequest {
  bookId: string;
  bookTitle: string;
  thesis: string;
  messages: Message[];
  recapNote?: string;
}

export interface GroupMemoryItem {
  id: string;
  bookId: string;
  distilledArgument: string;
  claimId?: string;
  counterQuestion?: string;
  status: "pending" | "approved" | "rejected";
  processing?: "pending" | "failed" | "blocked";
  createdAt: string;
}

export interface GroupMemoryNominateRequest {
  inviteCode: string;
  bookId: string;
  distilledArgument: string;
  claimId?: string;
  counterQuestion?: string;
}

export interface GroupMemoryReviewRequest {
  inviteCode: string;
  itemId: string;
  decision: "approved" | "rejected";
}

export interface SarvamKeyStatus {
  configured: boolean;
  source: "session" | "env" | "none";
  masked?: string;
}

export type TranslateModel = "mayura:v1" | "sarvam-translate:v1";

export type TranslateMode =
  | "formal"
  | "modern-colloquial"
  | "classic-colloquial"
  | "code-mixed";

export interface BookPagesResponse {
  bookId: string;
  pageCount: number;
  page: number;
  pages: SourcePassage[];
}

export interface TranslateRequest {
  text: string;
  targetLanguageCode: VoiceLanguageCode;
  sourceLanguageCode?: VoiceLanguageCode | "auto";
  model?: TranslateModel;
  mode?: TranslateMode;
  customPrompt?: string;
}

export interface TranslateResponse {
  translatedText: string;
  strategy: "translate" | "prompt";
  model: string;
  mode: TranslateMode;
  targetLanguageCode: VoiceLanguageCode;
  cached: boolean;
  truncated?: boolean;
}

export interface DebatePassageSeed {
  bookId: string;
  label: string;
  text: string;
  source: "original" | "translated";
}

export function chunkText(text: string, maxChars: number): string[] {
  if (!Number.isSafeInteger(maxChars) || maxChars < 2) throw new RangeError("maxChars must be an integer of at least 2.");
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  const blocks = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";

  const pushPiece = (piece: string) => {
    const clean = piece.trim();
    if (!clean) return;
    if (clean.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      const sentences = clean.split(/(?<=[.!?।॥])\s+/);
      let sentenceBuf = "";
      for (const sentence of sentences) {
        if (!sentence) continue;
        if (sentence.length > maxChars) {
          if (sentenceBuf) {
            chunks.push(sentenceBuf);
            sentenceBuf = "";
          }
          for (const word of sentence.match(/\S+/gu) ?? []) {
            const next = sentenceBuf ? `${sentenceBuf} ${word}` : word;
            if (next.length <= maxChars) {
              sentenceBuf = next;
              continue;
            }
            if (sentenceBuf) chunks.push(sentenceBuf);
            sentenceBuf = "";
            if (word.length <= maxChars) {
              sentenceBuf = word;
              continue;
            }
            for (const character of word) {
              if (sentenceBuf.length + character.length > maxChars) {
                chunks.push(sentenceBuf);
                sentenceBuf = "";
              }
              sentenceBuf += character;
            }
          }
          if (sentenceBuf) chunks.push(sentenceBuf);
          sentenceBuf = "";
          continue;
        }
        const next = sentenceBuf ? `${sentenceBuf} ${sentence}` : sentence;
        if (next.length > maxChars) {
          chunks.push(sentenceBuf);
          sentenceBuf = sentence;
        } else {
          sentenceBuf = next;
        }
      }
      if (sentenceBuf) chunks.push(sentenceBuf);
      return;
    }

    const candidate = current ? `${current}\n\n${clean}` : clean;
    if (candidate.length > maxChars) {
      chunks.push(current);
      current = clean;
    } else {
      current = candidate;
    }
  };

  for (const block of blocks) pushPiece(block);
  if (current) chunks.push(current);
  return chunks;
}

const SPEECH_LIGATURES: Record<string, string> = {
  "\uFB00": "ff",
  "\uFB01": "fi",
  "\uFB02": "fl",
  "\uFB03": "ffi",
  "\uFB04": "ffl",
  "\uFB05": "st",
  "\uFB06": "st",
};
const SPEECH_LIGATURE_RE = /[\uFB00-\uFB06]/g;
// Strip BOM, soft hyphen, and ASCII control chars while preserving Indic ZWJ/ZWNJ (\u200C/\u200D).
const SPEECH_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\uFEFF]/g;
const SPEECH_DEHYPHEN_PREV_RE = /([A-Za-z]{2,})[-‐‑]$/;
const SPEECH_DEHYPHEN_NEXT_RE = /^([a-z]{2,})/;
const SPEECH_PAGE_ONLY_RE = /^(?:[-–—]\s*)?\d{1,4}(?:\s*[-–—])?$|^page\s+\d+(?:\s+(?:of|\/)\s+\d+)?$/i;

/** Smooths extracted PDF text for natural TTS narration while keeping paragraph breaks. */
export function cleanTextForSpeech(text: string): string {
  const normalized = text
    .replace(SPEECH_CONTROL_RE, "")
    .replace(SPEECH_LIGATURE_RE, (ch) => SPEECH_LIGATURES[ch] ?? ch)
    .replace(/\u00A0/g, " ")
    .replace(/\r\n/g, "\n")
    .trim();
  if (!normalized) return "";

  return normalized
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split(/\n/).map((line) => line.trim()).filter(Boolean);
      if (lines.length === 0) return "";
      let joined = lines[0];
      for (let i = 1; i < lines.length; i += 1) {
        if (SPEECH_DEHYPHEN_PREV_RE.test(joined) && SPEECH_DEHYPHEN_NEXT_RE.test(lines[i])) {
          joined = joined.replace(/[-‐‑]$/, "") + lines[i];
        } else {
          joined = `${joined} ${lines[i]}`;
        }
      }
      return joined
        .replace(/\s*\[\d+(?:\s*[,–-]\s*\d+)*\]/g, "")
        .replace(/\bpage\s+\d+(?:\s+(?:of|\/)\s+\d+)?\b/gi, "")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
    })
    .filter((block) => block.length > 0 && !SPEECH_PAGE_ONLY_RE.test(block))
    .join("\n\n");
}
