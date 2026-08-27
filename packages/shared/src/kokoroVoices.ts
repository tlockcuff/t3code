import type { TtsVoiceOption } from "./speech.ts";

export const DEFAULT_KOKORO_VOICE_ID = "af_heart";
export const KOKORO_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";

export interface KokoroVoice extends TtsVoiceOption {
  readonly gender: "Female" | "Male";
}

const voices: readonly KokoroVoice[] = [
  {
    uri: "af_heart",
    name: "Heart",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: true,
  },
  {
    uri: "af_bella",
    name: "Bella",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_nicole",
    name: "Nicole",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_sarah",
    name: "Sarah",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_aoede",
    name: "Aoede",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_kore",
    name: "Kore",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_alloy",
    name: "Alloy",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_nova",
    name: "Nova",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_sky",
    name: "Sky",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_jessica",
    name: "Jessica",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "af_river",
    name: "River",
    lang: "en-US",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "am_michael",
    name: "Michael",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_fenrir",
    name: "Fenrir",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_puck",
    name: "Puck",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_echo",
    name: "Echo",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_eric",
    name: "Eric",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_liam",
    name: "Liam",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_onyx",
    name: "Onyx",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_adam",
    name: "Adam",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "am_santa",
    name: "Santa",
    lang: "en-US",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "bf_emma",
    name: "Emma",
    lang: "en-GB",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "bf_isabella",
    name: "Isabella",
    lang: "en-GB",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "bf_alice",
    name: "Alice",
    lang: "en-GB",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "bf_lily",
    name: "Lily",
    lang: "en-GB",
    gender: "Female",
    localService: true,
    default: false,
  },
  {
    uri: "bm_george",
    name: "George",
    lang: "en-GB",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "bm_fable",
    name: "Fable",
    lang: "en-GB",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "bm_daniel",
    name: "Daniel",
    lang: "en-GB",
    gender: "Male",
    localService: true,
    default: false,
  },
  {
    uri: "bm_lewis",
    name: "Lewis",
    lang: "en-GB",
    gender: "Male",
    localService: true,
    default: false,
  },
];

export const KOKORO_VOICES: readonly KokoroVoice[] = voices;

export function resolveKokoroVoiceId(voiceUri: string): string {
  if (voices.some((voice) => voice.uri === voiceUri)) {
    return voiceUri;
  }
  return DEFAULT_KOKORO_VOICE_ID;
}

export function formatKokoroVoiceLabel(voice: KokoroVoice): string {
  const region = voice.lang === "en-GB" ? "British" : "American";
  return `${voice.name} · ${region} ${voice.gender}`;
}
