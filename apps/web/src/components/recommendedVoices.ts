import type { TtsModel, VoiceLanguageCode } from "@book-tale/shared";

export interface RecommendedVoice {
  id: string;
  name: string;
  tag: string;
  description: string;
  languageCode?: VoiceLanguageCode;
  languageCodes?: readonly VoiceLanguageCode[];
  models: readonly TtsModel[];
}

export const RECOMMENDED_VOICES: readonly RecommendedVoice[] = [
  // English — companions, narration, stories, essays, suspense
  {
    id: "sanchita_en_companion",
    name: "Sanchita",
    tag: "Companion",
    description: "Warm, natural companion voice — default for live debate.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash"],
  },
  {
    id: "aparna_en_companion",
    name: "Aparna",
    tag: "Companion",
    description: "Balanced companion voice — default for Bulbul v4 Pro.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "shubh_en_audiobook",
    name: "Shubh",
    tag: "Audiobook",
    description: "Smooth, steady long-form audiobook narration.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash"],
  },
  {
    id: "shubh_en_narration_gentle",
    name: "Shubh",
    tag: "Gentle",
    description: "Soft, reflective narration for essays and classics.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "sarang_en_narration",
    name: "Sarang",
    tag: "Reflective",
    description: "Calm inward reflection — ideal for philosophy.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash"],
  },
  {
    id: "chandrika_en_stories",
    name: "Chandrika",
    tag: "Stories",
    description: "Wry, expressive fiction storytelling.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "girish_en_documentary",
    name: "Girish",
    tag: "Essays",
    description: "Lucid, crisp voice for non-fiction and public argument.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "varun_en_suspense",
    name: "Varun",
    tag: "Suspense",
    description: "Contained dread for thrillers and gothic fiction.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "roopa_en_conversational",
    name: "Roopa",
    tag: "Casual",
    description: "Easy, natural conversational tone.",
    languageCode: "en-IN",
    languageCodes: ["en-IN"],
    models: ["bulbul:v4-flash"],
  },

  // Hinglish (EN/HI code-switching)
  {
    id: "sanchita_enhi_companion",
    name: "Sanchita",
    tag: "EN/HI",
    description: "Warm bilingual Hinglish companion.",
    languageCode: "en-IN",
    languageCodes: ["en-IN", "hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "ishita_enhi_companion",
    name: "Ishita",
    tag: "EN/HI",
    description: "Expressive bilingual Hinglish companion.",
    languageCode: "en-IN",
    languageCodes: ["en-IN", "hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "shubh_enhi_companion",
    name: "Shubh",
    tag: "EN/HI",
    description: "Balanced bilingual Hinglish companion.",
    languageCode: "en-IN",
    languageCodes: ["en-IN", "hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },

  // Regional Indian languages
  {
    id: "roopa_hi_narration",
    name: "Roopa",
    tag: "Hindi",
    description: "Warm Hindi book narration.",
    languageCode: "hi-IN",
    languageCodes: ["hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "simran_hi_narration",
    name: "Simran",
    tag: "Hindi",
    description: "Clear Hindi storytelling and narration.",
    languageCode: "hi-IN",
    languageCodes: ["hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "anand_hi_documentary",
    name: "Anand",
    tag: "Hindi · Essay",
    description: "Crisp Hindi documentary and essay voice.",
    languageCode: "hi-IN",
    languageCodes: ["hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "sanchita_hi_romantic",
    name: "Sanchita",
    tag: "Hindi · Soft",
    description: "Gentle, expressive Hindi voice.",
    languageCode: "hi-IN",
    languageCodes: ["hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "mukul_hi_suspense",
    name: "Mukul",
    tag: "Hindi · Drama",
    description: "Dramatic Hindi suspense narration.",
    languageCode: "hi-IN",
    languageCodes: ["hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "girish_hi_devotional",
    name: "Girish",
    tag: "Hindi · Calm",
    description: "Calm, resonant Hindi devotional tone.",
    languageCode: "hi-IN",
    languageCodes: ["hi-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "gokul_ta_narration",
    name: "Gokul",
    tag: "Tamil",
    description: "Clear Tamil book narration.",
    languageCode: "ta-IN",
    languageCodes: ["ta-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "aravind_ta_suspense",
    name: "Aravind",
    tag: "Tamil · Drama",
    description: "Tense Tamil suspense narration.",
    languageCode: "ta-IN",
    languageCodes: ["ta-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "kavitha_te_narration",
    name: "Kavitha",
    tag: "Telugu",
    description: "Warm Telugu book narration.",
    languageCode: "te-IN",
    languageCodes: ["te-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "tarun_te_narration",
    name: "Tarun",
    tag: "Telugu",
    description: "Steady Telugu storytelling.",
    languageCode: "te-IN",
    languageCodes: ["te-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "suchitra_kn_narration",
    name: "Suchitra",
    tag: "Kannada",
    description: "Warm Kannada book narration.",
    languageCode: "kn-IN",
    languageCodes: ["kn-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "mrunal_mr_narration",
    name: "Mrunal",
    tag: "Marathi",
    description: "Clear Marathi book narration.",
    languageCode: "mr-IN",
    languageCodes: ["mr-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "mukul_mr_stories",
    name: "Mukul",
    tag: "Marathi",
    description: "Expressive Marathi storytelling.",
    languageCode: "mr-IN",
    languageCodes: ["mr-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "harpreet_pa_narration",
    name: "Harpreet",
    tag: "Punjabi",
    description: "Warm Punjabi book narration.",
    languageCode: "pa-IN",
    languageCodes: ["pa-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },
  {
    id: "bimal_bn_suspense",
    name: "Bimal",
    tag: "Bengali",
    description: "Atmospheric Bengali narration.",
    languageCode: "bn-IN",
    languageCodes: ["bn-IN"],
    models: ["bulbul:v4-flash", "bulbul:v4-pro"],
  },

  // Classic Bulbul v3 fallbacks
  {
    id: "shubh",
    name: "Shubh",
    tag: "Classic",
    description: "Balanced default Bulbul v3 voice.",
    models: ["bulbul:v3"],
  },
  {
    id: "ritu",
    name: "Ritu",
    tag: "Classic",
    description: "Warm classic Bulbul v3 voice.",
    models: ["bulbul:v3"],
  },
  {
    id: "simran",
    name: "Simran",
    tag: "Classic",
    description: "Clear classic Bulbul v3 voice.",
    models: ["bulbul:v3"],
  },
  {
    id: "roopa",
    name: "Roopa",
    tag: "Classic",
    description: "Natural narration voice on Bulbul v3.",
    models: ["bulbul:v3"],
  },
  {
    id: "ishita",
    name: "Ishita",
    tag: "Classic",
    description: "Expressive classic Bulbul v3 voice.",
    models: ["bulbul:v3"],
  },
];

export function getRecommendedVoices(
  model: TtsModel,
  languageCode: VoiceLanguageCode,
  availableSpeakerIds: ReadonlySet<string>,
  showAllLanguages = false
): RecommendedVoice[] {
  const compatible = RECOMMENDED_VOICES.filter(
    (voice) => voice.models.includes(model) && availableSpeakerIds.has(voice.id)
  );
  if (model === "bulbul:v3" || showAllLanguages) {
    return compatible;
  }
  const forLanguage = compatible.filter(
    (voice) => voice.languageCodes?.includes(languageCode)
  );
  if (forLanguage.length > 0) {
    return forLanguage;
  }
  // Fallback to English picks when a language (e.g. gu-IN, ml-IN, od-IN) has no curated v4 speaker
  return compatible.filter((voice) => voice.languageCode === "en-IN");
}
