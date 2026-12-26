import assert from "node:assert/strict";
import test from "node:test";
import { VOICE_OPTIONS } from "../../../api/src/voiceCatalog";
import { RECOMMENDED_VOICES, getRecommendedVoices } from "./recommendedVoices";

const modelSpeakerSets = new Map(
  VOICE_OPTIONS.models.map((m) => [m.id, new Set(m.speakers.map((s) => s.id))])
);

test("every curated recommended voice exists in voiceCatalog for its declared models", () => {
  for (const voice of RECOMMENDED_VOICES) {
    for (const model of voice.models) {
      const set = modelSpeakerSets.get(model);
      assert.ok(set, `Missing model ${model} in VOICE_OPTIONS`);
      assert.ok(
        set.has(voice.id),
        `Speaker "${voice.id}" is missing from ${model} in voiceCatalog.ts`
      );
    }
  }
});

test("getRecommendedVoices excludes flash-only voices on bulbul:v4-pro", () => {
  const proSet = modelSpeakerSets.get("bulbul:v4-pro")!;
  const picks = getRecommendedVoices("bulbul:v4-pro", "en-IN", proSet);
  assert.ok(picks.length > 0);
  for (const pick of picks) {
    assert.ok(proSet.has(pick.id), `Unexpected non-Pro voice "${pick.id}"`);
  }
  assert.ok(!picks.some((p) => p.id === "shubh_en_audiobook"));
  assert.ok(!picks.some((p) => p.id === "sarang_en_narration"));
});

test("getRecommendedVoices returns regional picks and falls back for languages without curated v4 speakers", () => {
  const flashSet = modelSpeakerSets.get("bulbul:v4-flash")!;
  const tamil = getRecommendedVoices("bulbul:v4-flash", "ta-IN", flashSet);
  assert.deepEqual(
    tamil.map((v) => v.id),
    ["gokul_ta_narration", "aravind_ta_suspense"]
  );

  const odiaFallback = getRecommendedVoices("bulbul:v4-flash", "od-IN", flashSet);
  assert.ok(odiaFallback.length > 0);
  assert.ok(odiaFallback.every((v) => v.languageCode === "en-IN"));
});

test("getRecommendedVoices returns only classic v3 speakers for bulbul:v3", () => {
  const v3Set = modelSpeakerSets.get("bulbul:v3")!;
  const picks = getRecommendedVoices("bulbul:v3", "ta-IN", v3Set);
  assert.deepEqual(
    picks.map((v) => v.id),
    ["shubh", "ritu", "simran", "roopa", "ishita"]
  );
});
