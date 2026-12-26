import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  KeyRound,
  Loader2,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Volume2,
} from "lucide-react";
import type {
  SarvamKeyStatus,
  TtsModel,
  VoiceLanguageCode,
  VoiceOptionsResponse,
  VoiceSettings,
} from "@book-tale/shared";
import {
  FALLBACK_VOICE_SETTINGS,
  clearSarvamKey,
  getSarvamKeyStatus,
  previewVoice,
  saveSarvamKey,
  writeStoredVoiceSettings,
} from "../api";
import { getRecommendedVoices } from "./recommendedVoices";

const FALLBACK_MODELS = [
  {
    id: "bulbul:v4-flash" as const,
    label: "Bulbul v4 Flash",
    defaultSpeaker: "sanchita_en_companion",
    supportsCustomSpeaker: true,
    supportsTemperature: true,
    transportNote: undefined as string | undefined,
    speakers: [
      { id: "sanchita_en_companion", label: "Sanchita — Companion (EN)" },
      { id: "simran_en_customer", label: "Simran — Customer (EN)" },
      { id: "simran_enhi_customer", label: "Simran — Customer (EN/HI)" },
      { id: "shubh_enhi_ads", label: "Shubh — Ads (EN/HI)" },
    ],
  },
];

const FALLBACK_LANGUAGES: Array<{ code: VoiceLanguageCode; label: string }> = [
  { code: "en-IN", label: "English (India)" },
  { code: "hi-IN", label: "Hindi" },
  { code: "bn-IN", label: "Bengali" },
  { code: "gu-IN", label: "Gujarati" },
  { code: "kn-IN", label: "Kannada" },
  { code: "ml-IN", label: "Malayalam" },
  { code: "mr-IN", label: "Marathi" },
  { code: "od-IN", label: "Odia" },
  { code: "pa-IN", label: "Punjabi" },
  { code: "ta-IN", label: "Tamil" },
  { code: "te-IN", label: "Telugu" },
];

const FALLBACK_RANGES = {
  pace: { min: 0.5, max: 2.0, step: 0.05 },
  pitch: { min: -0.5, max: 0.5, step: 0.05 },
  loudness: { min: 0.1, max: 2.5, step: 0.1 },
  temperature: { min: 0.01, max: 1.0, step: 0.05 },
};

export type KeyStatusState = "unknown" | "configured" | "missing" | "error";

export function VoiceSettingsPanel({
  idPrefix,
  activeMode,
  voiceOptions,
  voiceSettings,
  onChange,
  languageLabel = "Language (STT & TTS)",
  previewDisabled = false,
  onBeforePreview,
  stopPreviewRef,
  onKeyConfigured,
  onKeyStatusChange,
  reservedSpeakerId,
  bookMoodLabel,
  usingBookVoice = true,
  onResetBookVoice,
  bookId,
  showLanguage = true,
}: {
  idPrefix: string;
  activeMode: "demo" | "live";
  voiceOptions: VoiceOptionsResponse | null;
  voiceSettings: VoiceSettings;
  onChange: (next: VoiceSettings) => void;
  languageLabel?: string;
  previewDisabled?: boolean;
  onBeforePreview?: () => void;
  onKeyConfigured?: (configured: boolean) => void;
  onKeyStatusChange?: (status: KeyStatusState) => void;
  reservedSpeakerId?: string;
  stopPreviewRef?: React.MutableRefObject<(() => void) | null>;
  bookMoodLabel?: string;
  usingBookVoice?: boolean;
  onResetBookVoice?: () => void;
  bookId?: string;
  showLanguage?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [fineTuneOpen, setFineTuneOpen] = useState(false);
  const [showAllPicks, setShowAllPicks] = useState(false);
  const [customSpeakerMode, setCustomSpeakerMode] = useState(false);
  const [customSpeakerDraft, setCustomSpeakerDraft] = useState(voiceSettings.speaker);

  const [sarvamKeyStatus, setSarvamKeyStatus] = useState<SarvamKeyStatus | null>(null);
  const [keyStatusState, setKeyStatusState] = useState<KeyStatusState>("unknown");
  useEffect(() => {
    onKeyStatusChange?.(keyStatusState);
    if (keyStatusState === "configured") onKeyConfigured?.(true);
    else if (keyStatusState === "missing") onKeyConfigured?.(false);
  }, [keyStatusState, onKeyConfigured, onKeyStatusChange]);
  const [sarvamKeyDraft, setSarvamKeyDraft] = useState("");
  const [sarvamKeyBusy, setSarvamKeyBusy] = useState(false);
  const [sarvamKeyMsg, setSarvamKeyMsg] = useState("");
  const [sarvamKeyErr, setSarvamKeyErr] = useState("");
  const keyMutatedRef = useRef(false);

  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  const stopPreview = () => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
    }
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewBusy(false);
    setPreviewPlaying(false);
  };

  useEffect(() => {
    if (stopPreviewRef) stopPreviewRef.current = stopPreview;
    return () => {
      if (stopPreviewRef) stopPreviewRef.current = null;
      stopPreview();
    };
  }, [stopPreviewRef]);

  useEffect(() => {
    const activeModel = voiceOptions?.models.find((m) => m.id === voiceSettings.ttsModel);
    if (
      activeModel &&
      activeModel.supportsCustomSpeaker &&
      !activeModel.speakers.some((s) => s.id === voiceSettings.speaker)
    ) {
      setCustomSpeakerMode(true);
      setCustomSpeakerDraft(voiceSettings.speaker);
    }
  }, [voiceOptions, voiceSettings.ttsModel, voiceSettings.speaker]);

  useEffect(() => {
    const abort = new AbortController();
    void getSarvamKeyStatus(abort.signal)
      .then((status) => {
        if (!keyMutatedRef.current) {
          setSarvamKeyStatus(status);
          setKeyStatusState(status.configured ? "configured" : "missing");
        }
      })
      .catch(() => {
        if (!abort.signal.aborted && !keyMutatedRef.current) {
          setKeyStatusState("error");
        }
      });
    return () => abort.abort();
  }, []);

  const update = (patch: Partial<VoiceSettings>) => {
    if (previewBusy || previewPlaying) stopPreview();
    const next = { ...voiceSettings, ...patch };
    writeStoredVoiceSettings(next, bookId);
    onChange(next);
  };

  const models = voiceOptions?.models ?? FALLBACK_MODELS;
  const languages = voiceOptions?.languages ?? FALLBACK_LANGUAGES;
  const ranges = voiceOptions?.ranges ?? FALLBACK_RANGES;
  const activeModel = models.find((m) => m.id === voiceSettings.ttsModel) ?? models[0];
  const activeSpeakerIds = new Set(activeModel.speakers.map((s) => s.id));
  const recommendedVoices = getRecommendedVoices(
    activeModel.id,
    voiceSettings.languageCode,
    activeSpeakerIds,
    showLanguage && showAllPicks
  ).filter((pick) => pick.id !== reservedSpeakerId);

  const handleModelChange = (nextModelId: TtsModel) => {
    const model = models.find((m) => m.id === nextModelId);
    const defaultSpeaker =
      model?.defaultSpeaker ?? (nextModelId === "bulbul:v3" ? "shubh" : "sanchita_en_companion");
    setCustomSpeakerMode(false);
    setCustomSpeakerDraft(defaultSpeaker);
    update({ ttsModel: nextModelId, speaker: defaultSpeaker });
  };

  const handleReset = () => {
    const defaults = voiceOptions?.defaults ?? FALLBACK_VOICE_SETTINGS;
    setCustomSpeakerMode(false);
    setCustomSpeakerDraft(defaults.speaker);
    writeStoredVoiceSettings(defaults);
    onChange({ ...defaults });
  };

  const handlePreview = async () => {
    if (previewPlaying || previewBusy) {
      stopPreview();
      return;
    }
    onBeforePreview?.();
    setPreviewError("");
    setPreviewBusy(true);
    const abort = new AbortController();
    previewAbortRef.current = abort;
    try {
      const blob = await previewVoice(voiceSettings, abort.signal);
      if (abort.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      previewUrlRef.current = url;
      previewAudioRef.current = audio;
      audio.onended = () => stopPreview();
      audio.onerror = () => {
        stopPreview();
        setPreviewError("Could not play preview audio.");
      };
      setPreviewBusy(false);
      setPreviewPlaying(true);
      await audio.play();
    } catch (err) {
      if (abort.signal.aborted) return;
      stopPreview();
      setPreviewError(err instanceof Error ? err.message : "Could not preview voice.");
    }
  };

  const handleSaveKey = async () => {
    const trimmed = sarvamKeyDraft.trim();
    if (!trimmed) return;
    keyMutatedRef.current = true;
    setSarvamKeyBusy(true);
    setSarvamKeyErr("");
    setSarvamKeyMsg("");
    try {
      const next = await saveSarvamKey(trimmed);
      setSarvamKeyStatus(next);
      setKeyStatusState(next.configured ? "configured" : "missing");
      setSarvamKeyDraft("");
      setSarvamKeyMsg(`Saved for this session (${next.masked ?? "active"}).`);
    } catch (err) {
      setSarvamKeyErr(err instanceof Error ? err.message : "Could not save API key.");
    } finally {
      setSarvamKeyBusy(false);
    }
  };

  const handleClearKey = async () => {
    keyMutatedRef.current = true;
    setSarvamKeyBusy(true);
    setSarvamKeyErr("");
    setSarvamKeyMsg("");
    try {
      const next = await clearSarvamKey();
      setSarvamKeyStatus(next);
      setKeyStatusState(next.configured ? "configured" : "missing");
      setSarvamKeyMsg(
        next.source === "env" ? "Cleared session key (using server .env key)." : "Cleared session key."
      );
    } catch (err) {
      setSarvamKeyErr(err instanceof Error ? err.message : "Could not clear API key.");
    } finally {
      setSarvamKeyBusy(false);
    }
  };

  return (
    <div className="sidebar-memory-box">
      <button
        type="button"
        className="memory-accordion-toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="memory-accordion-label">
          <Volume2 size={13} /> Voice settings
        </span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>

      {open && (
        <div className="memory-controls voice-controls">
          {(bookMoodLabel || (onResetBookVoice && !usingBookVoice)) && (
            <div className="voice-mood-row">
              {bookMoodLabel && (
                <span className="pill pill-muted pill-sm">Tone: {bookMoodLabel}</span>
              )}
              {onResetBookVoice && !usingBookVoice && (
                <button
                  type="button"
                  className="reader-link-btn"
                  onClick={() => {
                    setCustomSpeakerMode(false);
                    onResetBookVoice();
                  }}
                >
                  <RotateCcw size={11} style={{ verticalAlign: "-1px", marginRight: 4 }} />
                  Reset to book’s voice
                </button>
              )}
            </div>
          )}
          <div className="group-code-field voice-select-field">
            <label htmlFor={`${idPrefix}-voice-model`}>Model</label>
            <select
              id={`${idPrefix}-voice-model`}
              value={voiceSettings.ttsModel}
              onChange={(event) => handleModelChange(event.target.value as TtsModel)}
            >
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
            {activeModel.transportNote && <small>{activeModel.transportNote}</small>}
          </div>

          <div className="group-code-field voice-select-field">
            <label htmlFor={`${idPrefix}-voice-speaker`}>Speaker / persona</label>
            {recommendedVoices.length > 0 && (
              <div className="voice-picks" role="group" aria-label="Recommended Bulbul voices">
                <div className="voice-picks-header">
                  <span>Top picks</span>
                  {showLanguage && activeModel.id !== "bulbul:v3" && (
                    <button
                      type="button"
                      className="voice-picks-toggle"
                      onClick={() => setShowAllPicks((prev) => !prev)}
                    >
                      {showAllPicks ? "This language" : "All languages"}
                    </button>
                  )}
                </div>
                <div className="voice-picks-grid">
                  {recommendedVoices.map((pick) => {
                    const isSelected = !customSpeakerMode && voiceSettings.speaker === pick.id;
                    return (
                      <button
                        key={pick.id}
                        type="button"
                        className={`voice-pick-chip${isSelected ? " active" : ""}`}
                        aria-pressed={isSelected}
                        title={pick.description}
                        onClick={() => {
                          setCustomSpeakerMode(false);
                          setCustomSpeakerDraft(pick.id);
                          const patch: Partial<VoiceSettings> = { speaker: pick.id };
                          if (showLanguage && pick.languageCode) {
                            patch.languageCode = pick.languageCode;
                          }
                          update(patch);
                        }}
                      >
                        <strong>{pick.name}</strong>
                        <span>{pick.tag}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <select
              id={`${idPrefix}-voice-speaker`}
              value={customSpeakerMode ? "__custom__" : voiceSettings.speaker}
              onChange={(event) => {
                if (event.target.value === "__custom__") {
                  setCustomSpeakerDraft(voiceSettings.speaker);
                  setCustomSpeakerMode(true);
                  return;
                }
                setCustomSpeakerMode(false);
                setCustomSpeakerDraft(event.target.value);
                update({ speaker: event.target.value });
              }}
            >
              {!customSpeakerMode && !activeModel.speakers.some(speaker => speaker.id === voiceSettings.speaker) && (
                <option value={voiceSettings.speaker}>{voiceSettings.speaker}</option>
              )}
              {activeModel.speakers.map((speaker) => (
                <option key={speaker.id} value={speaker.id}>
                  {speaker.label}
                </option>
              ))}
              {activeModel.supportsCustomSpeaker && (
                <option value="__custom__">Custom persona ID…</option>
              )}
            </select>
            {activeModel.supportsCustomSpeaker && customSpeakerMode && (
              <input
                id={`${idPrefix}-custom-speaker`}
                aria-label="Custom speaker persona ID"
                type="text"
                maxLength={64}
                placeholder="e.g. sanchita_en_companion"
                value={customSpeakerDraft}
                onChange={(event) => {
                  const sanitized = event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "");
                  setCustomSpeakerDraft(sanitized);
                  if (sanitized.length >= 2) {
                    update({ speaker: sanitized });
                  }
                }}
              />
            )}
            <button
              type="button"
              className="voice-preview-btn"
              disabled={previewDisabled}
              onClick={() => void handlePreview()}
            >
              {previewBusy ? (
                <>
                  <Loader2 size={12} className="spin" /> Loading preview…
                </>
              ) : previewPlaying ? (
                <>
                  <Square size={11} fill="currentColor" /> Stop preview
                </>
              ) : (
                <>
                  <Play size={12} /> Preview voice
                </>
              )}
            </button>
            {previewError && (
              <small className="sarvam-key-err" role="alert">
                {previewError}
              </small>
            )}
          </div>

          {showLanguage && <div className="group-code-field voice-select-field">
            <label htmlFor={`${idPrefix}-voice-language`}>{languageLabel}</label>
            <select
              id={`${idPrefix}-voice-language`}
              value={voiceSettings.languageCode}
              onChange={(event) =>
                update({ languageCode: event.target.value as VoiceLanguageCode })
              }
            >
              {languages.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>}

          <button
            type="button"
            className="voice-finetune-toggle"
            aria-expanded={fineTuneOpen}
            onClick={() => setFineTuneOpen((prev) => !prev)}
          >
            <span>
              <SlidersHorizontal size={12} /> Fine-tune
            </span>
            {fineTuneOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>

          {fineTuneOpen && (
            <div className="voice-sliders">
              <label className="voice-slider-row">
                <span>Pace</span>
                <strong>{voiceSettings.pace.toFixed(2)}×</strong>
                <input
                  type="range"
                  min={ranges.pace.min}
                  max={ranges.pace.max}
                  step={ranges.pace.step}
                  value={voiceSettings.pace}
                  onChange={(event) => update({ pace: Number(event.target.value) })}
                />
              </label>
              <label className="voice-slider-row">
                <span>Pitch</span>
                <strong>{voiceSettings.pitch.toFixed(2)}</strong>
                <input
                  type="range"
                  min={ranges.pitch.min}
                  max={ranges.pitch.max}
                  step={ranges.pitch.step}
                  value={voiceSettings.pitch}
                  onChange={(event) => update({ pitch: Number(event.target.value) })}
                />
              </label>
              <label className="voice-slider-row">
                <span>Loudness</span>
                <strong>{voiceSettings.loudness.toFixed(1)}</strong>
                <input
                  type="range"
                  min={ranges.loudness.min}
                  max={ranges.loudness.max}
                  step={ranges.loudness.step}
                  value={voiceSettings.loudness}
                  onChange={(event) => update({ loudness: Number(event.target.value) })}
                />
              </label>
              {activeModel.supportsTemperature !== false && (
                <label className="voice-slider-row">
                  <span>Expressiveness</span>
                  <strong>{voiceSettings.temperature.toFixed(2)}</strong>
                  <input
                    type="range"
                    min={ranges.temperature.min}
                    max={ranges.temperature.max}
                    step={ranges.temperature.step}
                    value={voiceSettings.temperature}
                    onChange={(event) => update({ temperature: Number(event.target.value) })}
                  />
                </label>
              )}
            </div>
          )}

          {!bookId && (
            <button type="button" className="voice-reset-btn" onClick={handleReset}>
              <RotateCcw size={12} /> Reset defaults
            </button>
          )}

          <form
            className="group-code-field sarvam-key-section"
            onSubmit={(event) => {
              event.preventDefault();
              void handleSaveKey();
            }}
          >
            <label htmlFor={`${idPrefix}-sarvam-key`}>
              <KeyRound size={12} /> Sarvam API key
            </label>
            <small>
              {activeMode === "demo"
                ? "Server is in demo mode — session keys are stored, but live Sarvam calls require SARVAM_MODE=live."
                : sarvamKeyStatus?.source === "session"
                  ? `Using session key (${sarvamKeyStatus.masked ?? "active"}).`
                  : sarvamKeyStatus?.source === "env"
                    ? "Using server .env key."
                    : keyStatusState === "error"
                      ? "Could not verify key status — narration will check on play."
                      : keyStatusState === "unknown"
                        ? "Checking key status…"
                        : "No key configured — add your own for this session."}
            </small>
            <div className="sarvam-key-row">
              <input
                id={`${idPrefix}-sarvam-key`}
                type="password"
                autoComplete="off"
                placeholder="sk_…"
                value={sarvamKeyDraft}
                disabled={sarvamKeyBusy}
                onChange={(event) => setSarvamKeyDraft(event.target.value)}
              />
              <button
                type="submit"
                className="voice-key-btn"
                disabled={sarvamKeyBusy || !sarvamKeyDraft.trim()}
              >
                Save
              </button>
            </div>
            {sarvamKeyStatus?.source === "session" && (
              <button
                type="button"
                className="voice-reset-btn"
                disabled={sarvamKeyBusy}
                onClick={() => void handleClearKey()}
              >
                Clear session key
              </button>
            )}
            {sarvamKeyMsg && (
              <small className="sarvam-key-ok" role="status">
                {sarvamKeyMsg}
              </small>
            )}
            {sarvamKeyErr && (
              <small className="sarvam-key-err" role="alert">
                {sarvamKeyErr}
              </small>
            )}
            <small>Held in server memory for your session only — never logged or saved to disk.</small>
          </form>
        </div>
      )}
    </div>
  );
}
