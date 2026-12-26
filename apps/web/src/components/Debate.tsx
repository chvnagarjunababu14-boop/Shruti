import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUp,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileText,
  GitFork,
  Headphones,
  Info,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Share2,
  ShieldCheck,
  Sparkles,
  Square,
  UserRound,
  Users,
  Volume2,
  X,
} from "lucide-react";
import type {
  Book,
  BookReferenceLink,
  CitationCheck,
  DebatePassageSeed,
  DebateResponse,
  DigestResponse,
  GroupMemoryItem,
  HealthResponse,
  JournalEntry,
  Message,
  ReaderMemory,
  RecapResponse,
  SourcePassage,
  SpokenSegment,
  VoiceOptionsResponse,
  VoiceSessionState,
  VoiceSettings,
} from "@book-tale/shared";
import {
  consumeDebatePassageSeed,
  getVoiceOptions,
  nominateGroupMemory,
  postDigest,
  postRecap,
  readStoredGroupCode,
  readStoredResponsePrompt,
  readStoredUseMemory,
  readStoredVoiceSettings,
  request,
  retainMemory,
  writeStoredGroupCode,
  writeStoredResponsePrompt,
  writeStoredUseMemory,
  writeStoredVoiceSettings,
} from "../api";
import { audioEngine } from "../audio/audioEngine";
import {
  buildBookSignatureVoice,
  isUsingBookSignatureVoice,
  MOOD_LABELS,
  readSoundPrefs,
} from "../audio/soundPrefs";
import { useSpeechPlayer } from "../hooks/useSpeechPlayer";
import { createVoiceClient, type VoiceClient } from "../voice";
import { BookCover } from "./BookCover";
import { BookDialog } from "./BookDialog";
import { SoundMixer } from "./SoundMixer";
import { ResponsePromptPanel } from "./ResponsePromptPanel";
import { VoiceSettingsPanel } from "./VoiceSettingsPanel";

interface Turn extends Message {
  sources?: SourcePassage[];
  grounding?: CitationCheck;
  recalledMemories?: ReaderMemory[];
  groupMemories?: GroupMemoryItem[];
  verseRefs?: BookReferenceLink[];
}

const MAX_MESSAGES = 24;
const MAX_TURNS = MAX_MESSAGES / 2;

function getStarterPrompts(book: Book): string[] {
  if (book.source === "upload") {
    return [
      "What is the strongest argument in this PDF, and where might it fall short?",
      "Challenge the author’s core assumption using a real-world counterexample.",
      "Which passage in this book deserves the most skepticism?",
    ];
  }
  if (book.genre === "Philosophy") {
    return [
      `I disagree with this idea from ${book.title} — isn’t it unrealistic in everyday life?`,
      "What modern situation would break this argument completely?",
      "What is the strongest counterargument a critic would raise against this thesis?",
    ];
  }
  if (
    book.genre === "Novels" ||
    book.genre === "Thriller & Suspense" ||
    book.genre === "Action & Sci-Fi" ||
    book.genre === "Romance" ||
    book.genre === "Mystery & Satire"
  ) {
    return [
      `Was the main conflict in ${book.title} really avoidable, or does the author make it seem too simple?`,
      "Which character’s decision do you think is hardest to defend?",
      "Does this theme still hold up in today’s world, or has society outgrown it?",
    ];
  }
  return [
    `This sounds ideal in ${book.title}, but who gets left out of that vision?`,
    "What concrete tradeoff does the author gloss over here?",
    "Would this argument convince someone with fewer privileges or more responsibilities?",
  ];
}

function passageDraft(seed: DebatePassageSeed): string {
  const quote = seed.text.length > 600 ? `${seed.text.slice(0, 600).trimEnd()}…` : seed.text;
  return `Regarding this passage (${seed.label}):\n\n"${quote}"\n\n`;
}

export function Debate({
  book,
  books,
  health,
  onSelect,
  onEnd,
  onDeleteBook,
  onSaveJournal,
}: {
  book: Book;
  books: Book[];
  health?: HealthResponse;
  onSelect: (book: Book) => void;
  onEnd: () => void;
  onDeleteBook: (book: Book) => Promise<void>;
  onSaveJournal: (payload: {
    book: Book;
    messages: Message[];
    mode: "demo" | "live";
    recapNote?: string;
  }) => JournalEntry;
}) {
  const [messages, setMessages] = useState<Turn[]>([]);
  const [passageSeed, setPassageSeed] = useState<DebatePassageSeed | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [context, setContext] = useState(false);
  const [thesisCollapsed, setThesisCollapsed] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [savedAtLength, setSavedAtLength] = useState<number | null>(null);
  const [saveStatus, setSaveStatus] = useState("");
  const [recapOpen, setRecapOpen] = useState(false);
  const [recapNote, setRecapNote] = useState("");
  const [aiRecap, setAiRecap] = useState<RecapResponse | null>(null);
  const [recapBusy, setRecapBusy] = useState(false);
  const [recapError, setRecapError] = useState("");
  const [copiedRecap, setCopiedRecap] = useState(false);
  const [exitAfterRecap, setExitAfterRecap] = useState(false);

  // Memory & group controls
  const [useMemory, setUseMemory] = useState(() => readStoredUseMemory());
  const [groupCode, setGroupCode] = useState(() => readStoredGroupCode());
  const [memoryPanelOpen, setMemoryPanelOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareArg, setShareArg] = useState("");
  const [shareQuestion, setShareQuestion] = useState("");
  const [shareStatus, setShareStatus] = useState("");
  const [shareError, setShareError] = useState("");
  const [shareBusy, setShareBusy] = useState(false);

  // Brief Me digest
  const [digest, setDigest] = useState<DigestResponse | null>(null);
  const [spokenDigest, setSpokenDigest] = useState<string | null>(null);
  const [digestBusy, setDigestBusy] = useState(false);
  const [digestError, setDigestError] = useState("");
  const [digestSpeaking, setDigestSpeaking] = useState(false);
  const [interruptedSegment, setInterruptedSegment] = useState<SpokenSegment | undefined>();

  // Voice state
  const [voiceState, setVoiceState] = useState<VoiceSessionState>("ready");
  const [partialCaption, setPartialCaption] = useState("");
  const [micBlocked, setMicBlocked] = useState(false);
  const [voiceStreamText, setVoiceStreamText] = useState("");
  const [voiceOptions, setVoiceOptions] = useState<VoiceOptionsResponse | null>(null);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettings>(() => readStoredVoiceSettings());
  const [responsePrompt, setResponsePrompt] = useState<string>(() => readStoredResponsePrompt());
  const stopPreviewRef = useRef<(() => void) | null>(null);
  const speech = useSpeechPlayer();

  const controller = useRef<AbortController | null>(null);
  const digestController = useRef<AbortController | null>(null);
  const recapController = useRef<AbortController | null>(null);
  const voiceClientRef = useRef<VoiceClient | null>(null);
  const messagesRef = useRef<Turn[]>([]);
  const pendingVoiceUserRef = useRef<string | null>(null);
  const pendingVoiceModeRef = useRef<"debate" | "digest">("debate");
  const voiceAssembledRef = useRef("");
  const threadEnd = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const recapInputRef = useRef<HTMLTextAreaElement>(null);

  messagesRef.current = messages;

  const starterPrompts = useMemo(
    () =>
      book.starterPrompts && book.starterPrompts.length === 3
        ? book.starterPrompts
        : getStarterPrompts(book),
    [book]
  );
  const userTurnCount = Math.ceil(messages.length / 2);
  const isComplete = messages.length >= MAX_MESSAGES;
  const remainingChars = 4000 - draft.length;
  const isSavedCurrent = savedAtLength === messages.length && messages.length > 0;
  const activeMode: "demo" | "live" = health?.mode === "live" ? "live" : "demo";
  const memoryEnabled = health?.memoryMode !== "off";
  const validGroupCode =
    book.source === "sample" && groupCode.trim().length >= 4 ? groupCode.trim() : undefined;
  const voiceAvailable = Boolean(health?.voiceReady) && !micBlocked;
  const isVoiceBusy = voiceState === "listening" || voiceState === "finalizing" || voiceState === "responding";
  const isAnyBusy = busy || isVoiceBusy;
  const usingDefaultVoiceSlot = voiceSettings.speaker === "sanchita_en_companion";
  const effectiveVoiceSettings = useMemo(
    () =>
      book.audioProfile && usingDefaultVoiceSlot
        ? buildBookSignatureVoice(book, voiceSettings.languageCode, voiceSettings.ttsModel)
        : voiceSettings,
    [book, usingDefaultVoiceSlot, voiceSettings]
  );
  const usingBookVoice = isUsingBookSignatureVoice(book, effectiveVoiceSettings);
  const bookMoodLabel = book.audioProfile ? MOOD_LABELS[book.audioProfile.mood] : undefined;

  const handleResponsePromptChange = (next: string) => {
    setResponsePrompt(next);
    writeStoredResponsePrompt(next);
  };
  const activeCustomPrompt = responsePrompt.trim() || undefined;

  const handleResetBookVoice = () => {
    const next: VoiceSettings = { ...voiceSettings, speaker: "sanchita_en_companion" };
    writeStoredVoiceSettings(next);
    setVoiceSettings(next);
  };

  const connected = useMemo(
    () =>
      (book.connections ?? [])
        .map((conn) => {
          const target = books.find((item) => item.id === conn.bookId);
          return target ? { book: target, theme: conn.theme } : null;
        })
        .filter((item): item is { book: Book; theme: string } => item !== null),
    [book, books]
  );

  useEffect(() => {
    const client = createVoiceClient(book.id, {
      onState(nextState) {
        setVoiceState(nextState);
        if (nextState === "ready") {
          setDigestSpeaking(false);
        }
      },
      onPartial(_turnId, text) {
        setPartialCaption(text);
      },
      onFinal(_turnId, text) {
        setPartialCaption("");
        if (pendingVoiceModeRef.current === "digest") return;
        pendingVoiceUserRef.current = text;
        voiceAssembledRef.current = "";
        setVoiceStreamText("");
        if (messagesRef.current.length === 0) setThesisCollapsed(true);
      },
      onSegment(_replyId, segment) {
        if (pendingVoiceModeRef.current === "digest") {
          setDigestSpeaking(true);
          setSpokenDigest((previous) => previous ? `${previous} ${segment.text}` : segment.text);
          return;
        }
        voiceAssembledRef.current = voiceAssembledRef.current
          ? `${voiceAssembledRef.current} ${segment.text}`
          : segment.text;
        setVoiceStreamText(voiceAssembledRef.current);
      },
      onComplete(_replyId, interrupted, grounding) {
        setDigestSpeaking(false);
        if (pendingVoiceModeRef.current === "digest") {
          pendingVoiceModeRef.current = "debate";
          return;
        }
        const userText = pendingVoiceUserRef.current;
        const replyText = voiceAssembledRef.current.trim();
        pendingVoiceUserRef.current = null;
        voiceAssembledRef.current = "";
        setVoiceStreamText("");
        if (userText && replyText) {
          setMessages((prev) => [
            ...prev,
            { role: "user", content: userText },
            { role: "assistant", content: replyText, grounding },
          ]);
          if (!interrupted) setInterruptedSegment(undefined);
        }
      },
      onError(code, message) {
        setError(message);
        setPartialCaption("");
        setDigestSpeaking(false);
        if (code === "EMPTY_TRANSCRIPT") {
          pendingVoiceUserRef.current = null;
        }
      },
    });
    voiceClientRef.current = client;
    return () => {
      client.dispose();
      voiceClientRef.current = null;
    };
  }, [book.id]);

  useEffect(() => {
    const seed = consumeDebatePassageSeed(book.id);
    if (!seed) return;
    setPassageSeed(seed);
    const prefill = passageDraft(seed);
    setDraft(previous => previous.trim() ? previous : prefill);
  }, [book.id]);

  useEffect(() => {
    const abort = new AbortController();
    void getVoiceOptions(abort.signal)
      .then((catalog) => setVoiceOptions(catalog))
      .catch(() => {
        // Keep safe local fallback settings when offline.
      });
    return () => abort.abort();
  }, []);

  const handleSpeakMessage = (text: string, index: number) => {
    const key = `msg-${index}`;
    const isStopping = speech.activeKey === key || speech.busyKey === key;
    if (!isStopping) {
      const prefs = readSoundPrefs();
      audioEngine.setPrefs(prefs);
      if (prefs.ambienceEnabled && book.audioProfile?.ambience) {
        audioEngine.startAmbience(book.audioProfile.ambience);
      }
    }
    return speech.play(key, text.slice(0, 2000), effectiveVoiceSettings, {
      maxChunkChars: 2000,
      mood: book.audioProfile?.mood,
      onBeforePlay: () => stopPreviewRef.current?.(),
    });
  };

  useEffect(() => {
    audioEngine.setDucking(
      isVoiceBusy || digestSpeaking || speech.activeKey !== null || speech.busyKey !== null
    );
  }, [isVoiceBusy, digestSpeaking, speech.activeKey, speech.busyKey]);

  useEffect(() => {
    audioEngine.setPrefs(readSoundPrefs());
    return () => {
      stopPreviewRef.current?.();
      speech.stop();
      controller.current?.abort();
      digestController.current?.abort();
      recapController.current?.abort();
      audioEngine.clearScheduledCues();
      audioEngine.stopAmbience();
      audioEngine.setDucking(false);
    };
  }, []);

  useEffect(() => {
    if (messages.length || busy || voiceStreamText) {
      threadEnd.current?.scrollIntoView({ block: "end", behavior: "smooth" });
    }
  }, [messages, busy, voiceStreamText]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  useEffect(() => {
    if (!recapOpen && !shareOpen) return;
    if (recapOpen) recapInputRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setRecapOpen(false);
        setShareOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [recapOpen, shareOpen]);

  useEffect(() => {
    const onGlobalKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (busy || isVoiceBusy || digestSpeaking)) {
        handleStop();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  });

  function updateUseMemory(next: boolean) {
    setUseMemory(next);
    writeStoredUseMemory(next);
  }

  function updateGroupCode(next: string) {
    setGroupCode(next);
    writeStoredGroupCode(next);
  }

  async function sendText(rawText: string) {
    const text = rawText.trim();
    if (controller.current || !text || isComplete) return;

    const next: Message[] = [
      ...messages.map(({ role, content }) => ({ role, content })),
      { role: "user", content: text },
    ];
    const active = new AbortController();
    controller.current = active;
    setBusy(true);
    setError("");
    if (messages.length === 0) setThesisCollapsed(true);

    try {
      const result = await request<DebateResponse>("/api/debate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bookId: book.id,
          messages: next,
          useMemory: memoryEnabled ? useMemory : false,
          ...(validGroupCode ? { groupCode: validGroupCode } : {}),
          ...(interruptedSegment ? { interruptedSegment } : {}),
          ...(activeCustomPrompt ? { customPrompt: activeCustomPrompt } : {}),
        }),
        signal: active.signal,
      });
      setMessages((previous) => [
        ...previous,
        next[next.length - 1],
        {
          ...result.message,
          sources: result.sources,
          grounding: result.grounding,
          recalledMemories: result.recalledMemories,
          groupMemories: result.groupMemories,
          verseRefs: result.verseRefs,
        },
      ]);
      setInterruptedSegment(undefined);
      setPassageSeed(null);
      setDraft("");
    } catch (err) {
      if (!active.signal.aborted) {
        setError(err instanceof Error ? err.message : "Please try again.");
      }
    } finally {
      if (controller.current === active) {
        controller.current = null;
        setBusy(false);
      }
    }
  }

  async function handleVoiceToggle() {
    const client = voiceClientRef.current;
    if (!client || !voiceAvailable || isComplete) return;
    setError("");

    if (voiceState === "listening") {
      audioEngine.playSfx("mic-end");
      client.endTurn();
      return;
    }
    if (voiceState === "responding") {
      audioEngine.playSfx("mic-end");
      const heard = client.stopReply();
      if (pendingVoiceModeRef.current === "digest" && heard) {
        setInterruptedSegment(heard);
      }
      setDigestSpeaking(false);
    }

    pendingVoiceModeRef.current = "debate";
    try {
      const prefs = readSoundPrefs();
      audioEngine.setPrefs(prefs);
      audioEngine.playSfx("mic-start");
      await client.startTurn({
        mode: "debate",
        useMemory: memoryEnabled ? useMemory : false,
        groupCode: validGroupCode,
        messages: messagesRef.current.map(({ role, content }) => ({ role, content })),
        interruptedSegment,
        voice: effectiveVoiceSettings,
        ...(activeCustomPrompt ? { customPrompt: activeCustomPrompt } : {}),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to start microphone.";
      if (/denied|permission|notallowed/i.test(msg)) {
        setMicBlocked(true);
      }
      setError(msg);
      setVoiceState("ready");
    }
  }

  async function handleBriefMe() {
    if (digestBusy) return;
    digestController.current?.abort();
    const ac = new AbortController();
    digestController.current = ac;
    setDigestBusy(true);
    setDigestError("");
    try {
      const result = await postDigest(
        {
          bookId: book.id,
          ...(validGroupCode ? { groupCode: validGroupCode } : {}),
          ...(activeCustomPrompt ? { customPrompt: activeCustomPrompt } : {}),
        },
        ac.signal
      );
      setSpokenDigest(null);
      setDigest(result);
    } catch (err) {
      if (!ac.signal.aborted) {
        setDigestError(err instanceof Error ? err.message : "Unable to generate briefing.");
      }
    } finally {
      if (digestController.current === ac) {
        digestController.current = null;
        setDigestBusy(false);
      }
    }
  }

  async function handlePlayDigest() {
    const client = voiceClientRef.current;
    if (!client || !health?.voiceReady) return;
    setDigestError("");
    setSpokenDigest(null);
    pendingVoiceModeRef.current = "digest";
    try {
      const prefs = readSoundPrefs();
      audioEngine.setPrefs(prefs);
      if (prefs.ambienceEnabled && book.audioProfile?.ambience) {
        audioEngine.startAmbience(book.audioProfile.ambience);
      }
      setDigestSpeaking(true);
      await client.startDigest({
        groupCode: validGroupCode,
        useMemory: memoryEnabled ? useMemory : false,
        voice: effectiveVoiceSettings,
        ...(activeCustomPrompt ? { customPrompt: activeCustomPrompt } : {}),
      });
    } catch (err) {
      pendingVoiceModeRef.current = "debate";
      setDigestSpeaking(false);
      setDigestError(err instanceof Error ? err.message : "Could not play spoken briefing.");
    }
  }

  function handlePauseAndPushBack() {
    const heard = voiceClientRef.current?.stopReply();
    const fallbackSeg = digest?.segments.at(-1);
    const seg = heard ?? fallbackSeg;
    if (seg) {
      setInterruptedSegment(seg);
    }
    setDigestSpeaking(false);
    pendingVoiceModeRef.current = "debate";
    textareaRef.current?.focus();
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void sendText(draft);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (!isAnyBusy && draft.trim() && !isComplete) {
        void sendText(draft);
      }
    }
  }

  function handleStop() {
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
    speech.stop();
    stopPreviewRef.current?.();
    const heard = voiceClientRef.current?.stopReply();
    if (pendingVoiceModeRef.current === "digest" && heard) {
      setInterruptedSegment(heard);
    }
    setDigestSpeaking(false);
    setPartialCaption("");
    setVoiceState("ready");
  }

  function handleReset() {
    handleStop();
    digestController.current?.abort();
    recapController.current?.abort();
    setMessages([]);
    setDraft("");
    setError("");
    setSavedAtLength(null);
    setSaveStatus("");
    setRecapNote("");
    setAiRecap(null);
    setRecapError("");
    setRecapOpen(false);
    setThesisCollapsed(false);
    setInterruptedSegment(undefined);
    textareaRef.current?.focus();
  }

  function saveCurrent(noteOverride?: string) {
    if (messages.length === 0) return;
    const trimmedMessages = messages.map(({ role, content }) => ({ role, content }));
    const note = (noteOverride ?? recapNote).trim() || undefined;
    const entry = onSaveJournal({
      book,
      messages: trimmedMessages,
      mode: activeMode,
      recapNote: note,
    });
    setSavedAtLength(messages.length);
    setSaveStatus("Saved to journal");

    if (memoryEnabled && useMemory) {
      void retainMemory(
        {
          bookId: book.id,
          bookTitle: book.title,
          thesis: book.thesis,
          messages: trimmedMessages,
          recapNote: note,
        },
        entry.id
      )
        .then((res) => {
          if (res.queued) setSaveStatus("Saved · syncing memory");
          else if (res.saved) setSaveStatus("Saved · memory updated");
        })
        .catch(() => {
          setSaveStatus("Saved locally (memory sync failed)");
        });
    }
  }

  async function handleGenerateRecap() {
    if (messages.length === 0 || recapBusy) return;
    recapController.current?.abort();
    const ac = new AbortController();
    recapController.current = ac;
    setRecapBusy(true);
    setRecapError("");
    try {
      const result = await postRecap(
        {
          bookId: book.id,
          messages: messages.map(({ role, content }) => ({ role, content })),
        },
        ac.signal
      );
      setAiRecap(result);
    } catch (err) {
      if (!ac.signal.aborted) {
        setRecapError(err instanceof Error ? err.message : "Could not generate AI recap.");
      }
    } finally {
      if (recapController.current === ac) {
        recapController.current = null;
        setRecapBusy(false);
      }
    }
  }

  async function handleCopyRecap() {
    if (!aiRecap) return;
    const md = [
      `## ${book.title} — Debate Recap`,
      `**Your position:** ${aiRecap.readerPosition}`,
      `**Strongest counterargument:** ${aiRecap.strongestCounterargument}`,
      `**Open question:** ${aiRecap.openQuestion}`,
    ].join("\n\n");
    try {
      await navigator.clipboard.writeText(md);
      setCopiedRecap(true);
      window.setTimeout(() => setCopiedRecap(false), 1800);
    } catch {
      // ignore
    }
  }

  async function handleShareSubmit(event: React.FormEvent) {
    event.preventDefault();
    const trimmedCode = groupCode.trim();
    const trimmedArg = shareArg.trim();
    const trimmedQ = shareQuestion.trim();
    setShareError("");
    setShareStatus("");

    if (trimmedCode.length < 4) {
      setShareError("Enter a group invite code (at least 4 characters).");
      return;
    }
    if (!trimmedArg || trimmedArg.length > 280) {
      setShareError("Distilled argument must be between 1 and 280 characters.");
      return;
    }
    if (trimmedQ.length > 200) {
      setShareError("Counter-question must be 200 characters or fewer.");
      return;
    }

    setShareBusy(true);
    try {
      await nominateGroupMemory({
        inviteCode: trimmedCode,
        bookId: book.id,
        distilledArgument: trimmedArg,
        ...(trimmedQ ? { counterQuestion: trimmedQ } : {}),
      });
      setShareStatus("Sent to Journal → Shared ideas with your group. Approve it there to activate.");
      setShareArg("");
      setShareQuestion("");
    } catch (err) {
      setShareError(err instanceof Error ? err.message : "Could not share with group.");
    } finally {
      setShareBusy(false);
    }
  }

  function handleEndClick() {
    if (messages.length >= 2 && !isSavedCurrent) {
      setExitAfterRecap(true);
      setRecapOpen(true);
      return;
    }
    onEnd();
  }

  async function handleCopy(content: string, index: number) {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedIndex(index);
      window.setTimeout(() => {
        setCopiedIndex((current) => (current === index ? null : current));
      }, 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <main className="debate-layout">
      <aside className="bookshelf" aria-label="Bookshelf">
        <div className="sidebar-current">
          <div className="sidebar-cover">
            <BookCover book={book} compact />
          </div>
          <div className="sidebar-current-info">
            <span className="pill pill-genre pill-sm">{book.genre}</span>
            <h2>{book.title}</h2>
            <p>{book.author}</p>
          </div>
          <button
            type="button"
            className="outline btn-sm btn-block"
            onClick={() => setContext(true)}
          >
            <Info size={14} /> Book context
          </button>
        </div>

        <div className="session-meter">
          <div className="session-meter-row">
            <span>Session progress</span>
            <strong>
              {userTurnCount} / {MAX_TURNS} turns
            </strong>
          </div>
          <div className="meter-track" aria-hidden="true">
            <div
              className="meter-fill"
              style={{ width: `${Math.min(100, (userTurnCount / MAX_TURNS) * 100)}%` }}
            />
          </div>
        </div>

        {memoryEnabled && (
          <div className="sidebar-memory-box">
            <button
              type="button"
              className="memory-accordion-toggle"
              aria-expanded={memoryPanelOpen}
              onClick={() => setMemoryPanelOpen((prev) => !prev)}
            >
              <span className="memory-accordion-label">
                <Brain size={13} /> Memory &amp; group
              </span>
              {memoryPanelOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            {memoryPanelOpen && (
              <div className="memory-controls">
                <label className="memory-toggle-row">
                  <input
                    type="checkbox"
                    id="use-memory-toggle"
                    checked={useMemory}
                    onChange={(event) => updateUseMemory(event.target.checked)}
                  />
                  <span>Use past debate memory</span>
                </label>
                {book.source === "sample" && (
                  <div className="group-code-field">
                    <label htmlFor="group-code-input">
                      <Users size={12} /> Group invite code
                    </label>
                    <input
                      id="group-code-input"
                      name="groupCode"
                      type="text"
                      maxLength={128}
                      placeholder="e.g. sunday-club"
                      value={groupCode}
                      onChange={(event) => updateGroupCode(event.target.value)}
                    />
                    <small>
                      {validGroupCode
                        ? "Group memory active for curated books."
                        : "Enter 4+ chars to share & recall group objections."}
                    </small>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {health?.voiceReady && (
          <VoiceSettingsPanel
            idPrefix="debate"
            activeMode={activeMode}
            voiceOptions={voiceOptions}
            voiceSettings={effectiveVoiceSettings}
            onChange={setVoiceSettings}
            reservedSpeakerId={book.audioProfile ? "sanchita_en_companion" : undefined}
            languageLabel="Language (STT & TTS)"
            previewDisabled={isAnyBusy}
            onBeforePreview={() => speech.stop()}
            stopPreviewRef={stopPreviewRef}
            bookMoodLabel={bookMoodLabel}
            usingBookVoice={usingBookVoice}
            onResetBookVoice={handleResetBookVoice}
          />
        )}

        <ResponsePromptPanel
          value={responsePrompt}
          onChange={handleResponsePromptChange}
          voiceLanguageCode={effectiveVoiceSettings.languageCode}
          disabled={isAnyBusy}
        />

        {connected.length > 0 && (
          <div className="sidebar-connected">
            <span className="eyebrow shelf-eyebrow">
              <GitFork size={11} /> Connected ideas
            </span>
            <div className="sidebar-connected-list">
              {connected.map(({ book: related, theme }) => (
                <button
                  type="button"
                  key={related.id}
                  className="connected-mini-link"
                  disabled={isAnyBusy}
                  onClick={() => onSelect(related)}
                >
                  <strong>{related.title}</strong>
                  <small>{theme}</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="shelf-section">
          <span className="eyebrow shelf-eyebrow">Switch book</span>
          <div className="shelf-list">
            {books.map((item) => {
              const active = item.id === book.id;
              return (
                <button
                  type="button"
                  key={item.id}
                  disabled={isAnyBusy}
                  onClick={() => onSelect(item)}
                  className={`shelf-book${active ? " selected" : ""}`}
                  aria-current={active ? "true" : undefined}
                >
                  <BookCover book={item} compact />
                  <span className="shelf-book-copy">
                    <strong>{item.title}</strong>
                    <small>{item.author}</small>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <a className="sidebar-back-link" href="#/library">
          <ArrowLeft size={15} /> Back to library
        </a>
      </aside>

      <section className="debate-main">
        <div className="debate-topbar">
          <div className="debate-topbar-title">
            <div className="mobile-book-thumb">
              <BookCover book={book} compact />
            </div>
            <div className="debate-title-text">
              <h1>{book.title}</h1>
              <p>
                {book.author}
                {book.pageCount ? ` · ${book.pageCount} pp` : ""}
              </p>
            </div>
          </div>

          <div className="debate-topbar-actions">
            <button
              type="button"
              className="ghost btn-sm mobile-only-btn"
              onClick={() => setContext(true)}
              aria-label="View book context"
            >
              <Info size={16} />
            </button>
            <a
              className="ghost btn-sm"
              href={`#/read/${book.id}`}
              title="Open this book in the Read & Narrate tab"
            >
              <BookOpen size={15} />
              <span className="hide-xs">Read</span>
            </a>
            <SoundMixer
              book={book}
              usingBookVoice={usingBookVoice}
              onResetBookVoice={handleResetBookVoice}
            />
            <button
              type="button"
              className="ghost btn-sm"
              disabled={digestBusy}
              onClick={() => void handleBriefMe()}
              title="Generate a 60-second spoken briefing on this book"
            >
              {digestBusy ? <Loader2 size={15} className="spin" /> : <Headphones size={15} />}
              <span className="hide-xs">Brief Me</span>
            </button>
            {messages.length > 0 && (
              <>
                {book.source === "sample" && memoryEnabled && (
                  <button
                    type="button"
                    className="ghost btn-sm"
                    onClick={() => {
                      setShareError("");
                      setShareStatus("");
                      const lastUser = [...messages].reverse().find((m) => m.role === "user");
                      if (lastUser && !shareArg) {
                        setShareArg(lastUser.content.slice(0, 280));
                      }
                      setShareOpen(true);
                    }}
                    title="Nominate a distilled argument for your reading group"
                  >
                    <Share2 size={15} />
                    <span className="hide-xs">Share</span>
                  </button>
                )}
                <button
                  type="button"
                  className="ghost btn-sm"
                  onClick={() => {
                    setExitAfterRecap(false);
                    setRecapOpen(true);
                  }}
                  title="Generate an AI debate recap or edit your takeaway"
                >
                  <Sparkles size={15} />
                  <span className="hide-xs">Recap</span>
                </button>
                <button
                  type="button"
                  className={`ghost btn-sm${isSavedCurrent ? " saved-btn" : ""}`}
                  onClick={() => {
                    if (!isSavedCurrent) saveCurrent();
                  }}
                  title={saveStatus || "Save conversation to your Debate Journal"}
                >
                  {isSavedCurrent ? <BookmarkCheck size={15} /> : <Bookmark size={15} />}
                  <span className="hide-xs">{isSavedCurrent ? "Saved" : "Save"}</span>
                </button>
                <button
                  type="button"
                  className="ghost btn-sm"
                  onClick={handleReset}
                  title="Start conversation over"
                >
                  <RotateCcw size={15} />
                  <span className="hide-xs">Restart</span>
                </button>
              </>
            )}
            <button type="button" className="outline btn-sm" onClick={handleEndClick}>
              End debate
            </button>
          </div>
        </div>

        <div className="debate-scroll">
          <div className="debate-inner">
            <div className={`thesis-card${thesisCollapsed ? " collapsed" : ""}`}>
              <div className="thesis-header">
                <span className="eyebrow">
                  {book.genre === "Novels"
                    ? "Theme to explore"
                    : book.source === "upload"
                      ? "Idea on the table"
                      : "Core thesis"}
                  {book.templateSource === "auto" && (
                    <span className="template-source-pill">Drafted from your PDF</span>
                  )}
                </span>
                <div className="thesis-header-actions">
                  <button
                    type="button"
                    className="text-button thesis-link"
                    onClick={() => setContext(true)}
                  >
                    Book context
                  </button>
                  {messages.length > 0 && (
                    <button
                      type="button"
                      className="icon-button thesis-toggle"
                      aria-label={thesisCollapsed ? "Expand thesis" : "Collapse thesis"}
                      aria-expanded={!thesisCollapsed}
                      onClick={() => setThesisCollapsed((prev) => !prev)}
                    >
                      {thesisCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                    </button>
                  )}
                </div>
              </div>
              {!thesisCollapsed ? (
                <blockquote className="thesis-quote">{book.thesis}</blockquote>
              ) : (
                <p className="thesis-preview">{book.thesis}</p>
              )}
            </div>

            {saveStatus && isSavedCurrent && (
              <div className="inline-status-note" role="status">
                <BookmarkCheck size={14} /> {saveStatus}
              </div>
            )}

            {(digest || digestError) && (
              <section className="digest-card" aria-label="Book briefing">
                <div className="digest-card-head">
                  <span className="eyebrow">
                    <Headphones size={12} /> 60-second briefing
                    {digest?.cached && spokenDigest === null && <span className="pill pill-muted pill-sm">Cached</span>}
                  </span>
                  <div className="digest-actions">
                    {digest && health?.voiceReady && !digestSpeaking && (
                      <button
                        type="button"
                        className="outline btn-sm"
                        onClick={() => void handlePlayDigest()}
                      >
                        <Play size={13} /> Listen
                      </button>
                    )}
                    {digestSpeaking && (
                      <button
                        type="button"
                        className="primary btn-sm"
                        onClick={handlePauseAndPushBack}
                      >
                        <Pause size={13} /> Pause &amp; Push Back
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Close briefing"
                      onClick={() => {
                        if (digestSpeaking) handlePauseAndPushBack();
                        setSpokenDigest(null);
                        setDigest(null);
                        setDigestError("");
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>
                </div>
                {digestError ? (
                  <p className="digest-error" role="alert">
                    {digestError}
                  </p>
                ) : (
                  digest && <p className="digest-script">{spokenDigest ?? digest.script}</p>
                )}
              </section>
            )}

            <div className="conversation" aria-live="polite">
              {messages.length === 0 && !voiceStreamText ? (
                <div className="conversation-empty">
                  <div className="empty-emblem">
                    <Sparkles size={22} strokeWidth={1.6} />
                  </div>
                  <h2>Where do you disagree?</h2>
                  <p>
                    Push back on the thesis with an objection, a counterexample,
                    or a question — or start with one of these prompts.
                  </p>
                  <div className="starter-grid">
                    {starterPrompts.map((prompt) => (
                      <button
                        type="button"
                        key={prompt}
                        className="starter-chip"
                        disabled={isAnyBusy}
                        onClick={() => void sendText(prompt)}
                      >
                        <span>{prompt}</span>
                        <ArrowUp size={14} className="starter-arrow" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((message, index) => {
                  const isUser = message.role === "user";
                  const turnNumber = Math.floor(index / 2) + 1;
                  const grounding = message.grounding;
                  const hasWarning = grounding?.status === "unverified_citations";
                  const isGrounded = grounding?.status === "grounded";
                  const isInsufficient = grounding?.status === "insufficient_evidence";
                  const sycophancy = grounding?.sycophancyFlags ?? [];
                  const recalled = message.recalledMemories ?? [];
                  const groupMem = message.groupMemories ?? [];

                  return (
                    <article
                      className={`message ${message.role}`}
                      key={`${index}-${message.role}`}
                    >
                      <div className="message-avatar" aria-hidden="true">
                        {isUser ? (
                          <UserRound size={18} strokeWidth={1.8} />
                        ) : (
                          <BookOpen size={18} strokeWidth={1.8} />
                        )}
                      </div>
                      <div className="message-content">
                        <div className="message-meta">
                          <h3>{isUser ? "You" : "AI debate partner"}</h3>
                          <span className="turn-tag">Turn {turnNumber}</span>
                          {!isUser && isGrounded && (
                            <span
                              className="grounding-badge verified"
                              title="All cited PDF pages and quotes matched retrieved passages"
                            >
                              <ShieldCheck size={12} />
                              {grounding.verifiedPages.length > 0
                                ? `Verified p. ${grounding.verifiedPages.join(", ")}`
                                : "Verified PDF refs"}
                            </span>
                          )}
                          {!isUser && hasWarning && (
                            <span
                              className="grounding-badge warning"
                              title="One or more citations or quotes could not be verified in the retrieved passages"
                            >
                              <AlertTriangle size={12} />
                              Check citations
                            </span>
                          )}
                          {!isUser && isInsufficient && (
                            <span className="grounding-badge muted">
                              <Info size={12} />
                              Limited PDF evidence
                            </span>
                          )}
                          {!isUser && sycophancy.length > 0 && (
                            <span
                              className="grounding-badge sycophancy"
                              title={`Soft-agreement phrasing detected: ${sycophancy.join(", ")}`}
                            >
                              Soft agreement
                            </span>
                          )}
                          {!isUser && (
                            <div className="message-meta-actions">
                              {health?.voiceReady && (
                                <button
                                  type="button"
                                  className={`speak-button${speech.activeKey === `msg-${index}` ? " playing" : ""}`}
                                  onClick={() => void handleSpeakMessage(message.content, index)}
                                  aria-label={
                                    speech.activeKey === `msg-${index}` || speech.busyKey === `msg-${index}`
                                      ? "Stop narration"
                                      : "Narrate response"
                                  }
                                  aria-pressed={speech.activeKey === `msg-${index}`}
                                  title={
                                    speech.activeKey === `msg-${index}`
                                      ? "Stop narration"
                                      : `Narrate with ${effectiveVoiceSettings.speaker}`
                                  }
                                >
                                  {speech.busyKey === `msg-${index}` ? (
                                    <>
                                      <Loader2 size={13} className="spin" /> Loading…
                                    </>
                                  ) : speech.activeKey === `msg-${index}` ? (
                                    <>
                                      <Square size={11} fill="currentColor" /> Stop
                                    </>
                                  ) : (
                                    <>
                                      <Volume2 size={13} /> Listen
                                    </>
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                className="copy-button"
                                onClick={() => void handleCopy(message.content, index)}
                                aria-label="Copy response"
                              >
                                {copiedIndex === index ? (
                                  <>
                                    <Check size={13} /> Copied
                                  </>
                                ) : (
                                  <>
                                    <Copy size={13} /> Copy
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="message-bubble">
                          <p>{message.content}</p>
                          {!isUser && speech.error?.key === `msg-${index}` && (
                            <p className="inline-speak-error" role="alert">
                              {speech.error.message}
                            </p>
                          )}

                          {!isUser && !!message.verseRefs?.length && (
                            <div className="verse-chip-row" aria-label="Cited Viśvarūpa verses">
                              {message.verseRefs
                                .filter((ref) => ref.url.startsWith("https://visvarupa.pages.dev/"))
                                .map((ref) => (
                                  <a
                                    key={ref.locus}
                                    href={ref.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="verse-chip"
                                    title={ref.excerpt ? `${ref.label}: ${ref.excerpt}` : ref.label}
                                  >
                                    <BookOpen size={11} aria-hidden="true" />
                                    <span>{ref.locus}</span>
                                    <ExternalLink size={11} aria-hidden="true" />
                                  </a>
                                ))}
                            </div>
                          )}

                          {!isUser && (recalled.length > 0 || groupMem.length > 0) && (
                            <div className="memory-badges-row">
                              {recalled.length > 0 && (
                                <details className="memory-badge private">
                                  <summary>
                                    <Brain size={12} /> From your past debates ({recalled.length})
                                  </summary>
                                  <ul>
                                    {recalled.map((mem, memIdx) => (
                                      <li key={mem.id ?? memIdx}>
                                        {mem.bookTitle && <strong>{mem.bookTitle}: </strong>}
                                        {mem.text}
                                      </li>
                                    ))}
                                  </ul>
                                </details>
                              )}
                              {groupMem.length > 0 && (
                                <details className="memory-badge group">
                                  <summary>
                                    <Users size={12} /> From your reading group ({groupMem.length})
                                  </summary>
                                  <ul>
                                    {groupMem.map((mem) => (
                                      <li key={mem.id}>
                                        {mem.distilledArgument}
                                        {mem.counterQuestion && (
                                          <em> — {mem.counterQuestion}</em>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                </details>
                              )}
                            </div>
                          )}

                          {hasWarning && grounding && (
                            <details className="citation-warning-detail">
                              <summary>
                                <AlertTriangle size={13} />
                                Unverified reference details
                              </summary>
                              <div className="warning-detail-body">
                                {grounding.unverifiedPages.length > 0 && (
                                  <p>
                                    <strong>Unverified page refs:</strong>{" "}
                                    {grounding.unverifiedPages.map((p) => `p. ${p}`).join(", ")}{" "}
                                    (not in the retrieved passage packet).
                                  </p>
                                )}
                                {grounding.flaggedQuotes.length > 0 && (
                                  <p>
                                    <strong>Quotes not matched verbatim:</strong>{" "}
                                    {grounding.flaggedQuotes.map((q) => `“${q}”`).join(" · ")}
                                  </p>
                                )}
                              </div>
                            </details>
                          )}

                          {!!message.sources?.length && (
                            <details className="sources">
                              <summary>
                                <FileText size={14} />
                                {message.sources.length} retrieved PDF{" "}
                                {message.sources.length === 1 ? "passage" : "passages"}
                              </summary>
                              <div className="sources-list">
                                {message.sources.map((source, sourceIndex) => (
                                  <blockquote key={sourceIndex}>
                                    <span className="source-page-pill">
                                      PDF page {source.page}
                                    </span>
                                    <p>{source.text}</p>
                                  </blockquote>
                                ))}
                              </div>
                            </details>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })
              )}

              {(busy || (voiceState === "responding" && !digestSpeaking)) && (
                <article className="message assistant thinking-message" role="status">
                  <div className="message-avatar" aria-hidden="true">
                    <BookOpen size={18} strokeWidth={1.8} />
                  </div>
                  <div className="message-content">
                    <div className="message-meta">
                      <h3>AI debate partner</h3>
                      <span className="turn-tag">
                        {voiceStreamText ? "Speaking…" : "Thinking…"}
                      </span>
                    </div>
                    <div className="thinking-bubble">
                      {voiceStreamText ? (
                        <span>{voiceStreamText}</span>
                      ) : (
                        <>
                          <span className="typing-dots" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </span>
                          <span>Considering your argument…</span>
                        </>
                      )}
                    </div>
                  </div>
                </article>
              )}

              {isComplete && (
                <div className="session-complete-card">
                  <h3>That’s a full 12-turn debate.</h3>
                  <p>
                    Generate an AI recap or save this debate to your journal, or start
                    a fresh round.
                  </p>
                  <div className="session-complete-actions">
                    <button
                      type="button"
                      className="primary btn-sm"
                      onClick={() => {
                        setExitAfterRecap(false);
                        setRecapOpen(true);
                      }}
                    >
                      <Bookmark size={15} /> {isSavedCurrent ? "Saved to journal" : "Recap & save"}
                    </button>
                    <button type="button" className="outline btn-sm" onClick={handleReset}>
                      <RotateCcw size={15} /> Start a new debate
                    </button>
                  </div>
                </div>
              )}

              <div ref={threadEnd} />
            </div>
          </div>
        </div>

        <div className="composer-dock">
          <div className="debate-inner">
            {error && (
              <div role="alert" className="error-banner composer-error">
                <span>{error}</span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Dismiss error"
                  onClick={() => setError("")}
                >
                  <X size={16} />
                </button>
              </div>
            )}

            {passageSeed && (
              <div className="debate-passage-seed" role="status">
                <span>
                  <strong>Passage from Read ({passageSeed.label}):</strong>{" "}
                  “{passageSeed.text.slice(0, 120)}
                  {passageSeed.text.length > 120 ? "…" : ""}”
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Dismiss passage context"
                  onClick={() => {
                    const prefix = passageDraft(passageSeed);
                    setDraft(previous => previous.startsWith(prefix) ? previous.slice(prefix.length) : previous);
                    setPassageSeed(null);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {interruptedSegment && (
              <div className="interrupted-pill" role="status">
                <span>
                  Responding to interrupted brief: “{interruptedSegment.text.slice(0, 90)}
                  {interruptedSegment.text.length > 90 ? "…" : ""}”
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Clear interrupted context"
                  onClick={() => setInterruptedSegment(undefined)}
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {(voiceState === "listening" || voiceState === "finalizing") && (
              <div className="caption-strip" aria-live="polite" role="status">
                <span className="caption-dot" aria-hidden="true" />
                <span>
                  {voiceState === "finalizing"
                    ? "Finalizing what you said…"
                    : partialCaption || "Listening… click the mic again to send."}
                </span>
              </div>
            )}

            <form className="composer" onSubmit={handleSubmit}>
              <label htmlFor="argument" className="visually-hidden">
                Your argument
              </label>
              <textarea
                ref={textareaRef}
                id="argument"
                name="argument"
                placeholder={
                  isComplete
                    ? "Session complete — restart above to continue debating."
                    : "Challenge the thesis, share a counterexample, or ask a question…"
                }
                rows={1}
                maxLength={4000}
                value={draft}
                disabled={busy || isComplete}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleKeyDown}
              />

              <div className="composer-toolbar">
                <div className="composer-left-tools">
                  {voiceAvailable ? (
                    <button
                      type="button"
                      className={`voice-chip voice-live${voiceState === "listening" ? " listening" : ""}`}
                      disabled={voiceState === "finalizing" || isComplete}
                      onClick={() => void handleVoiceToggle()}
                      aria-pressed={voiceState === "listening"}
                      title={
                        voiceState === "listening"
                          ? "Click to stop and send speech"
                          : "Click to start speaking"
                      }
                    >
                      <Mic size={15} />
                      <span>
                        {voiceState === "listening"
                          ? "Send voice"
                          : voiceState === "finalizing"
                            ? "Finalizing…"
                            : "Speak"}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="voice-chip"
                      disabled
                      aria-describedby="voice-status"
                      title={
                        micBlocked
                          ? "Microphone permission was denied — type your reply instead"
                          : "Voice push-to-talk is unavailable right now"
                      }
                    >
                      {micBlocked ? <MicOff size={15} /> : <Mic size={15} />}
                      <span>{micBlocked ? "Mic blocked" : "Voice"}</span>
                      {!micBlocked && <span className="soon-tag">Soon</span>}
                    </button>
                  )}
                  <span id="voice-status" className="visually-hidden">
                    {voiceAvailable
                      ? "Click Speak to talk with your voice partner."
                      : "You can debate by typing."}
                  </span>
                  {draft.length > 3000 && (
                    <span className={`char-counter${remainingChars < 200 ? " low" : ""}`}>
                      {remainingChars} left
                    </span>
                  )}
                </div>

                {busy || voiceState === "responding" || digestSpeaking ? (
                  <button
                    type="button"
                    className="stop-button"
                    onClick={handleStop}
                    aria-label="Stop generating"
                  >
                    <Square size={14} fill="currentColor" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="submit"
                    className="primary send-button"
                    aria-label="Send argument"
                    disabled={!draft.trim() || isComplete}
                  >
                    <span>Send</span>
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </form>

            <div className="debate-footer">
              <small>
                {activeMode === "live"
                  ? "Live AI via Sarvam (audio & text processed) · Verify against book."
                  : "Demo mode · Scripted replies · No credits used."}
              </small>
              <small className="kbd-hint">
                <kbd>Enter</kbd> send · <kbd>Shift</kbd>+<kbd>Enter</kbd> newline · <kbd>Esc</kbd> stop
              </small>
            </div>
          </div>
        </div>
      </section>

      {recapOpen && (
        <div
          className="recap-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="recap-dialog-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setRecapOpen(false);
          }}
        >
          <div className="recap-modal">
            <button
              type="button"
              className="icon-button dialog-close"
              aria-label="Close recap"
              onClick={() => setRecapOpen(false)}
            >
              <X size={18} />
            </button>
            <span className="eyebrow">
              <Bookmark size={12} /> Debate recap
            </span>
            <h2 id="recap-dialog-title">Recap &amp; save this debate</h2>
            <p>
              Keep your {userTurnCount}-turn debate on <strong>{book.title}</strong> in
              your journal{memoryEnabled && useMemory ? " and sync your stance to memory." : "."}
            </p>

            <div className="recap-ai-section">
              <div className="recap-ai-head">
                <button
                  type="button"
                  className="outline btn-sm"
                  disabled={recapBusy || messages.length === 0}
                  onClick={() => void handleGenerateRecap()}
                >
                  {recapBusy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                  {aiRecap ? "Regenerate AI recap" : "Generate AI recap"}
                </button>
                {aiRecap && (
                  <button type="button" className="ghost btn-sm" onClick={() => void handleCopyRecap()}>
                    {copiedRecap ? <Check size={14} /> : <Copy size={14} />}
                    {copiedRecap ? "Copied" : "Copy recap"}
                  </button>
                )}
              </div>
              {recapError && (
                <p className="digest-error" role="alert">
                  {recapError}
                </p>
              )}
              {aiRecap && (
                <div className="recap-ai-grid">
                  <div>
                    <strong>Your position</strong>
                    <p>{aiRecap.readerPosition}</p>
                  </div>
                  <div>
                    <strong>Strongest counterargument</strong>
                    <p>{aiRecap.strongestCounterargument}</p>
                  </div>
                  <div>
                    <strong>Open question</strong>
                    <p>{aiRecap.openQuestion}</p>
                  </div>
                </div>
              )}
            </div>

            <label htmlFor="recap-note-input" className="recap-label">
              Personal takeaway <span>(optional)</span>
            </label>
            <textarea
              ref={recapInputRef}
              id="recap-note-input"
              name="recapNote"
              rows={3}
              placeholder="What shifted in your thinking, or what question is still open?"
              value={recapNote}
              onChange={(event) => setRecapNote(event.target.value)}
            />
            <div className="recap-actions">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  saveCurrent(recapNote);
                  setRecapOpen(false);
                  if (exitAfterRecap) onEnd();
                }}
              >
                <BookmarkCheck size={16} />
                {exitAfterRecap ? "Save & return to library" : "Save to journal"}
              </button>
              {exitAfterRecap && (
                <button
                  type="button"
                  className="ghost"
                  onClick={() => {
                    setRecapOpen(false);
                    onEnd();
                  }}
                >
                  Exit without saving
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {shareOpen && (
        <div
          className="recap-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="share-dialog-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setShareOpen(false);
          }}
        >
          <form className="recap-modal share-modal" onSubmit={handleShareSubmit}>
            <button
              type="button"
              className="icon-button dialog-close"
              aria-label="Close share dialog"
              onClick={() => setShareOpen(false)}
            >
              <X size={18} />
            </button>
            <span className="eyebrow">
              <Users size={12} /> Reading group memory
            </span>
            <h2 id="share-dialog-title">Share a distilled argument</h2>
            <p>
              Propose one generalized objection from <strong>{book.title}</strong>. Personal
              chat logs are never shared, and items stay pending until approved.
            </p>
            <label htmlFor="share-group-code" className="recap-label">
              Group invite code
            </label>
            <input
              id="share-group-code"
              name="shareGroupCode"
              type="text"
              maxLength={128}
              placeholder="e.g. sunday-club"
              value={groupCode}
              onChange={(event) => updateGroupCode(event.target.value)}
            />
            <label htmlFor="share-argument" className="recap-label">
              Distilled argument <span>({shareArg.length}/280)</span>
            </label>
            <textarea
              id="share-argument"
              name="distilledArgument"
              rows={3}
              maxLength={280}
              placeholder="e.g. Algorithmic amplification spreads falsehoods faster than debate can answer them."
              value={shareArg}
              onChange={(event) => setShareArg(event.target.value)}
            />
            <label htmlFor="share-question" className="recap-label">
              Counter-question <span>(optional, {shareQuestion.length}/200)</span>
            </label>
            <input
              id="share-question"
              name="counterQuestion"
              type="text"
              maxLength={200}
              placeholder="When does amplification cross into direct harm?"
              value={shareQuestion}
              onChange={(event) => setShareQuestion(event.target.value)}
            />
            {shareError && (
              <p className="digest-error" role="alert">
                {shareError}
              </p>
            )}
            {shareStatus && (
              <p className="inline-status-note" role="status">
                <Check size={14} /> {shareStatus}
              </p>
            )}
            <div className="recap-actions">
              <button type="submit" className="primary" disabled={shareBusy}>
                {shareBusy ? <Loader2 size={15} className="spin" /> : <Share2 size={15} />}
                Nominate for group
              </button>
              <button type="button" className="ghost" onClick={() => setShareOpen(false)}>
                Close
              </button>
            </div>
          </form>
        </div>
      )}

      {context && (
        <BookDialog
          book={book}
          books={books}
          inDebate
          onClose={() => setContext(false)}
          onDelete={book.source === "upload" ? onDeleteBook : undefined}
          onStart={(nextBook) => {
            setContext(false);
            if (nextBook.id !== book.id) onSelect(nextBook);
          }}
        />
      )}
    </main>
  );
}
