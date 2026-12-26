import { useState } from "react";
import { ChevronDown, ChevronUp, RotateCcw, Sparkles } from "lucide-react";
import {
  RESPONSE_PROMPT_MAX_LENGTH,
  type VoiceLanguageCode,
} from "@book-tale/shared";

interface PromptPreset {
  label: string;
  prompt: string;
}

const LANGUAGE_NAMES: Partial<Record<VoiceLanguageCode, string>> = {
  "hi-IN": "Hindi",
  "bn-IN": "Bengali",
  "gu-IN": "Gujarati",
  "kn-IN": "Kannada",
  "ml-IN": "Malayalam",
  "mr-IN": "Marathi",
  "od-IN": "Odia",
  "pa-IN": "Punjabi",
  "ta-IN": "Tamil",
  "te-IN": "Telugu",
};

const PROMPT_PRESETS: readonly PromptPreset[] = [
  {
    label: "Simple Hinglish",
    prompt: "Reply in warm, conversational Hinglish (mix of Hindi and English) using everyday examples.",
  },
  {
    label: "Like I'm 14",
    prompt: "Explain ideas simply using relatable analogies suitable for a curious 14-year-old.",
  },
  {
    label: "Strict professor",
    prompt: "Respond like a sharp, rigorous philosophy professor who tests every assumption.",
  },
  {
    label: "Short & punchy",
    prompt: "Keep replies extra brief: 2 tight, memorable sentences ready to be spoken aloud.",
  },
  {
    label: "Storyteller",
    prompt: "Frame points vividly with brief imagery and narrative warmth, like a late-night storyteller.",
  },
];

const INDIC_NAME_RE =
  /\b(hindi|hinglish|tamil|telugu|kannada|malayalam|marathi|bengali|bangla|punjabi|gujarati|odia|oriya)\b/i;

export function ResponsePromptPanel({
  value,
  onChange,
  voiceLanguageCode,
  disabled = false,
}: {
  value: string;
  onChange: (next: string) => void;
  voiceLanguageCode: VoiceLanguageCode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trimmed = value.trim();
  const isActive = trimmed.length > 0;
  const languageName = LANGUAGE_NAMES[voiceLanguageCode];

  const presets: PromptPreset[] = languageName
    ? [
        {
          label: `Reply in ${languageName}`,
          prompt: `Respond entirely in natural, spoken ${languageName} suitable for reading aloud.`,
        },
        ...PROMPT_PRESETS,
      ]
    : [...PROMPT_PRESETS];

  const mentionsOtherLang =
    voiceLanguageCode === "en-IN" &&
    INDIC_NAME_RE.test(trimmed) &&
    !/\bhinglish\b/i.test(trimmed);

  return (
    <div className="sidebar-memory-box">
      <button
        type="button"
        className="memory-accordion-toggle"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span className="memory-accordion-label">
          <Sparkles size={13} /> Response prompt
          {isActive && <span className="prompt-panel-badge" aria-label="Custom prompt active">Active</span>}
        </span>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>

      {open && (
        <div className="memory-controls prompt-controls">
          <small className="prompt-helper">
            Steers how Sarvam replies (language, tone, depth, persona) before Bulbul speaks it aloud.
          </small>

          <textarea
            id="debate-response-prompt"
            className="prompt-textarea"
            rows={3}
            maxLength={RESPONSE_PROMPT_MAX_LENGTH}
            disabled={disabled}
            aria-label="Custom response prompt for Sarvam and Bulbul"
            placeholder="e.g. Reply in warm Hinglish, explain simply like I'm a college student, keep it punchy."
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />

          <div className="prompt-meta-row">
            <span>
              {value.length}/{RESPONSE_PROMPT_MAX_LENGTH}
            </span>
            {value.length > 0 && (
              <button
                type="button"
                className="prompt-clear-btn"
                disabled={disabled}
                onClick={() => onChange("")}
              >
                <RotateCcw size={11} /> Clear
              </button>
            )}
          </div>

          <div className="prompt-chips-grid" role="group" aria-label="Response style presets">
            {presets.map((preset) => {
              const selected = trimmed === preset.prompt;
              return (
                <button
                  key={preset.label}
                  type="button"
                  disabled={disabled}
                  className={`prompt-chip${selected ? " active" : ""}`}
                  aria-pressed={selected}
                  title={preset.prompt}
                  onClick={() => onChange(selected ? "" : preset.prompt)}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          {mentionsOtherLang && (
            <small className="prompt-hint">
              Tip: Match the voice &amp; language in <strong>Voice settings</strong> for natural Bulbul pronunciation.
            </small>
          )}
        </div>
      )}
    </div>
  );
}
