import {
  reserveQuotaBeforeSynthesis,
  refundQuotaReservation,
  QuotaExceededError
} from "./quota.js";

export { QuotaExceededError };

export const STORAGE_KEYS = {
  SETTINGS: "cloudread_settings",
  VOICES_CACHE: "cloudread_voices_cache"
};

export const DEFAULT_SETTINGS = {
  apiKey: "",
  voiceName: "",
  speed: 1.0,
  pitch: 0.0,
  volume: 1.0,
  autoStartOnPopup: true,
  favorites: []
};

export const VOICE_TIERS = [
  "Chirp 3 HD",
  "Studio",
  "Neural2",
  "WaveNet",
  "Standard",
  "Other"
];

const API_BASE = "https://texttospeech.googleapis.com/v1";
const textEncoder = new TextEncoder();

export function getVoiceTier(voiceName = "") {
  const lower = voiceName.toLowerCase();
  if (lower.includes("chirp3-hd") || lower.includes("chirp3")) {
    return "Chirp 3 HD";
  }
  if (lower.includes("-studio-")) {
    return "Studio";
  }
  if (lower.includes("-neural2-")) {
    return "Neural2";
  }
  if (lower.includes("-wavenet-")) {
    return "WaveNet";
  }
  if (lower.includes("-standard-")) {
    return "Standard";
  }
  return "Other";
}

export function getVoiceSubLabel(voiceName = "") {
  const tier = getVoiceTier(voiceName);
  if (tier !== "Other") {
    return tier;
  }
  const lower = voiceName.toLowerCase();
  if (lower.includes("chirp-hd")) return "Chirp HD";
  if (lower.includes("-journey-")) return "Journey";
  if (lower.includes("-news-")) return "News";
  if (lower.includes("-casual-")) return "Casual";
  if (lower.includes("-polyglot-")) return "Polyglot";
  return "Other";
}

export function voiceSupportsPitch(voiceName = "") {
  if (!voiceName) return true;
  const lower = voiceName.toLowerCase();
  const unsupportedTokens = [
    "chirp3",
    "chirp-hd",
    "chirp",
    "-journey-",
    "-studio-",
    "-casual-",
    "-polyglot-"
  ];
  return !unsupportedTokens.some((token) => lower.includes(token));
}

export function voiceSupportsSpeakingRate(voiceName = "") {
  if (!voiceName) return true;
  const lower = voiceName.toLowerCase();
  if (lower.includes("chirp3-hd")) return true;
  if (lower.includes("chirp-hd") || lower.includes("-journey-")) return false;
  return true;
}

export function clampApiSpeakingRate(voiceName = "", rate = 1.0) {
  const lower = voiceName.toLowerCase();
  if (lower.includes("chirp3-hd")) {
    return Math.min(2.0, Math.max(0.25, rate));
  }
  return Math.min(4.0, Math.max(0.25, rate));
}

const displayNamesCache = new Map();
export function getLanguageDisplayName(langCode = "") {
  if (!langCode) return "Unknown";
  if (displayNamesCache.has(langCode)) {
    return displayNamesCache.get(langCode);
  }
  try {
    const langNames = new Intl.DisplayNames(["en"], { type: "language" });
    const formatted = langNames.of(langCode) || langCode;
    displayNamesCache.set(langCode, formatted);
    return formatted;
  } catch {
    return langCode;
  }
}

export function formatApiError(status, payload, fallback = "Google Cloud TTS request failed.") {
  const apiMsg = payload?.error?.message || "";
  const apiStatus = payload?.error?.status || "";
  const reasons = (payload?.error?.details || [])
    .map((d) => d.reason)
    .filter(Boolean);
  const lower = apiMsg.toLowerCase();

  if (
    reasons.includes("API_KEY_INVALID") ||
    lower.includes("api key not valid") ||
    lower.includes("invalid api key")
  ) {
    return "Invalid Google Cloud API key. Verify the key in CloudRead Settings.";
  }

  if (
    reasons.includes("SERVICE_DISABLED") ||
    lower.includes("has not been used in project") ||
    lower.includes("is disabled") ||
    lower.includes("text-to-speech api has not been")
  ) {
    return "Cloud Text-to-Speech API is not enabled for this Google Cloud project. Enable 'Cloud Text-to-Speech API' in Google Cloud Console.";
  }

  if (
    reasons.includes("BILLING_DISABLED") ||
    lower.includes("billing") ||
    lower.includes("billing account")
  ) {
    return "Billing is not enabled on this Google Cloud project. Link a billing account in Google Cloud Console to use Cloud TTS.";
  }

  if (
    status === 429 ||
    apiStatus === "RESOURCE_EXHAUSTED" ||
    reasons.includes("RATE_LIMIT_EXCEEDED") ||
    lower.includes("quota")
  ) {
    return "Google Cloud TTS quota exceeded (429). Wait briefly or check your quotas in Google Cloud Console.";
  }

  if (status === 403 || apiStatus === "PERMISSION_DENIED") {
    return apiMsg
      ? `Access denied (403): ${apiMsg}`
      : "Access denied (403). Check API key restrictions and ensure Cloud Text-to-Speech API is permitted.";
  }

  if (status === 400 || apiStatus === "INVALID_ARGUMENT") {
    return apiMsg
      ? `Invalid TTS request (400): ${apiMsg}`
      : "Invalid TTS request parameters (400).";
  }

  if (apiMsg) {
    return `Google Cloud TTS error (${status}): ${apiMsg}`;
  }

  return fallback;
}

export async function loadSettings() {
  const data = await browser.storage.local.get(STORAGE_KEYS.SETTINGS);
  return {
    ...DEFAULT_SETTINGS,
    ...(data[STORAGE_KEYS.SETTINGS] || {}),
    favorites: Array.isArray(data[STORAGE_KEYS.SETTINGS]?.favorites)
      ? data[STORAGE_KEYS.SETTINGS].favorites
      : []
  };
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const next = { ...current, ...partial };
  await browser.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function loadVoicesCache() {
  const data = await browser.storage.local.get(STORAGE_KEYS.VOICES_CACHE);
  const cache = data[STORAGE_KEYS.VOICES_CACHE];
  if (!cache || !Array.isArray(cache.voices)) {
    return { voices: [], updatedAt: 0 };
  }
  return cache;
}

export async function saveVoicesCache(voices) {
  const cache = { voices, updatedAt: Date.now() };
  await browser.storage.local.set({ [STORAGE_KEYS.VOICES_CACHE]: cache });
  return cache;
}

export async function fetchGoogleVoices(apiKey, signal) {
  const trimmedKey = (apiKey || "").trim();
  if (!trimmedKey) {
    throw new Error("Please enter your Google Cloud API key first.");
  }

  const url = `${API_BASE}/voices?key=${encodeURIComponent(trimmedKey)}`;
  let response;
  try {
    response = await fetch(url, { method: "GET", signal });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new Error("Network error reaching Google Cloud TTS. Check your internet connection.");
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(formatApiError(response.status, payload, "Failed to load Google Cloud voices."));
  }

  const rawVoices = Array.isArray(payload.voices) ? payload.voices : [];
  const normalized = rawVoices
    .map((v) => {
      const languageCodes = Array.isArray(v.languageCodes) && v.languageCodes.length > 0
        ? v.languageCodes
        : ["en-US"];
      const primaryLang = languageCodes[0];
      return {
        name: v.name,
        languageCodes,
        primaryLang,
        languageLabel: getLanguageDisplayName(primaryLang),
        ssmlGender: v.ssmlGender || "NEUTRAL",
        naturalSampleRateHertz: v.naturalSampleRateHertz || 24000,
        tier: getVoiceTier(v.name),
        subLabel: getVoiceSubLabel(v.name),
        supportsPitch: voiceSupportsPitch(v.name),
        supportsSpeakingRate: voiceSupportsSpeakingRate(v.name)
      };
    })
    .sort((a, b) => {
      const tierOrder = VOICE_TIERS.indexOf(a.tier) - VOICE_TIERS.indexOf(b.tier);
      if (tierOrder !== 0) return tierOrder;
      const langCmp = a.primaryLang.localeCompare(b.primaryLang);
      if (langCmp !== 0) return langCmp;
      return a.name.localeCompare(b.name);
    });

  return normalized;
}

function base64ToAudioBlob(base64Str) {
  const binary = atob(base64Str);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: "audio/mpeg" });
}

export async function synthesizeGoogleTTS({
  apiKey,
  text,
  voiceName,
  languageCode,
  speed = 1.0,
  pitch = 0.0,
  signal
}) {
  const trimmedKey = (apiKey || "").trim();
  if (!trimmedKey) {
    throw new Error("Google Cloud API key is missing. Open Settings to configure your key.");
  }

  const cleanText = (text || "").trim();
  if (!cleanText) {
    throw new Error("Cannot synthesize empty text.");
  }

  if (signal?.aborted) {
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  const reservation = await reserveQuotaBeforeSynthesis({
    voiceName,
    text: cleanText
  });

  if (signal?.aborted) {
    await refundQuotaReservation(reservation);
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  const resolvedLang =
    languageCode ||
    (voiceName ? voiceName.split("-").slice(0, 2).join("-") : "en-US");

  const usePitch = voiceSupportsPitch(voiceName);
  const useSpeakingRate = voiceSupportsSpeakingRate(voiceName);
  const apiRate = useSpeakingRate ? clampApiSpeakingRate(voiceName, speed) : 1.0;

  const buildRequestBody = (allowPitch, allowRate) => {
    const audioConfig = {
      audioEncoding: "MP3"
    };
    if (allowRate) {
      audioConfig.speakingRate = Number(apiRate.toFixed(2));
    }
    if (allowPitch && Number.isFinite(pitch)) {
      audioConfig.pitch = Number(Math.max(-20, Math.min(20, pitch)).toFixed(1));
    }

    const voice = { languageCode: resolvedLang };
    if (voiceName) {
      voice.name = voiceName;
    }

    return {
      input: { text: cleanText },
      voice,
      audioConfig
    };
  };

  const endpoint = `${API_BASE}/text:synthesize?key=${encodeURIComponent(trimmedKey)}`;

  const executeRequest = async (body) => {
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal
      });
    } catch (err) {
      if (err.name === "AbortError") throw err;
      throw new Error("Network error contacting Google Cloud TTS.");
    }
    const payload = await response.json().catch(() => ({}));
    return { response, payload };
  };

  let synthesizedRate = useSpeakingRate ? apiRate : 1.0;
  let { response, payload } = await executeRequest(buildRequestBody(usePitch, useSpeakingRate));

  if (!response.ok && response.status === 400) {
    const msg = (payload?.error?.message || "").toLowerCase();
    if (
      msg.includes("pitch") ||
      msg.includes("speaking_rate") ||
      msg.includes("speaking rate") ||
      msg.includes("not supported")
    ) {
      synthesizedRate = 1.0;
      ({ response, payload } = await executeRequest(buildRequestBody(false, false)));
    }
  }

  if (!response.ok) {
    if ([400, 401, 403, 429].includes(response.status)) {
      await refundQuotaReservation(reservation);
    }
    throw new Error(formatApiError(response.status, payload, "Failed to synthesize speech."));
  }

  if (!payload.audioContent) {
    throw new Error("Google Cloud TTS returned an empty audio response.");
  }

  const audioBlob = base64ToAudioBlob(payload.audioContent);
  return {
    audioBlob,
    synthesizedRate,
    charCount: reservation.chunkCost
  };
}

export function pickDefaultVoice(voices = []) {
  if (!voices.length) return "";
  const preferred =
    voices.find((v) => v.primaryLang === "en-US" && v.tier === "Chirp 3 HD") ||
    voices.find((v) => v.primaryLang === "en-US" && v.tier === "Neural2") ||
    voices.find((v) => v.primaryLang.startsWith("en") && v.tier === "Chirp 3 HD") ||
    voices.find((v) => v.primaryLang.startsWith("en")) ||
    voices[0];
  return preferred ? preferred.name : "";
}

export function utf8ByteLength(str) {
  return textEncoder.encode(str).length;
}

function splitOversizedSentence(sentence, maxBytes) {
  const results = [];
  let remaining = sentence.trim();

  while (remaining && utf8ByteLength(remaining) > maxBytes) {
    let splitAt = -1;

    const clauseRegex = /[,;:\u2014\u2013]\s+/g;
    let match;
    while ((match = clauseRegex.exec(remaining)) !== null) {
      const candidateEnd = match.index + match[0].length;
      if (utf8ByteLength(remaining.slice(0, candidateEnd).trim()) <= maxBytes) {
        splitAt = candidateEnd;
      } else {
        break;
      }
    }

    if (splitAt === -1) {
      const spaceRegex = /\s+/g;
      while ((match = spaceRegex.exec(remaining)) !== null) {
        const candidateEnd = match.index + match[0].length;
        if (utf8ByteLength(remaining.slice(0, candidateEnd).trim()) <= maxBytes) {
          splitAt = candidateEnd;
        } else {
          break;
        }
      }
    }

    if (splitAt === -1) {
      let acc = "";
      let chars = 0;
      for (const ch of remaining) {
        if (utf8ByteLength(acc + ch) > maxBytes) break;
        acc += ch;
        chars += ch.length;
      }
      splitAt = Math.max(1, chars);
    }

    const piece = remaining.slice(0, splitAt).trim();
    if (piece) results.push(piece);
    remaining = remaining.slice(splitAt).trim();
  }

  if (remaining) {
    results.push(remaining);
  }
  return results;
}

function segmentIntoSentences(block) {
  const cleaned = block.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    try {
      const segmenter = new Intl.Segmenter(undefined, { granularity: "sentence" });
      const raw = [];
      for (const seg of segmenter.segment(cleaned)) {
        const s = seg.segment.trim();
        if (s) raw.push(s);
      }
      if (raw.length > 0) return raw;
    } catch {
      // Fallback below
    }
  }

  const abbrevPattern = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc|e\.g|i\.e|Fig|No|Inc|Ltd|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.$/i;
  const parts = cleaned.split(/(?<=[.!?\u3002\uFF01\uFF1F\u2026]["\u201D\u2019)\]]*)\s+/);
  const merged = [];

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (merged.length > 0 && abbrevPattern.test(merged[merged.length - 1])) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${trimmed}`;
    } else {
      merged.push(trimmed);
    }
  }
  return merged;
}

export function splitBlocksIntoChunks(blocks, maxBytes = 1200) {
  const chunks = [];
  for (const rawBlock of blocks) {
    const sentences = segmentIntoSentences(rawBlock);
    for (const sentence of sentences) {
      if (utf8ByteLength(sentence) <= maxBytes) {
        chunks.push(sentence);
      } else {
        chunks.push(...splitOversizedSentence(sentence, maxBytes));
      }
    }
  }
  return chunks;
}

export function getSampleTextForLanguage(langCode = "en-US") {
  const base = (langCode || "en").split("-")[0].toLowerCase();
  const samples = {
    en: "Hello! This is a preview of your selected Google Cloud voice in CloudRead.",
    es: "\u00A1Hola! Esta es una vista previa de la voz de Google Cloud seleccionada en CloudRead.",
    fr: "Bonjour ! Ceci est un aper\u00E7u de la voix Google Cloud s\u00E9lectionn\u00E9e dans CloudRead.",
    de: "Hallo! Dies ist eine Vorschau Ihrer ausgew\u00E4hlten Google-Cloud-Stimme in CloudRead.",
    it: "Ciao! Questa \u00E8 un'anteprima della voce Google Cloud selezionata in CloudRead.",
    pt: "Ol\u00E1! Esta \u00E9 uma pr\u00E9via da voz do Google Cloud selecionada no CloudRead.",
    ja: "\u3053\u3093\u306B\u3061\u306F\u3002\u3053\u308C\u306FCloudRead\u3067\u9078\u629E\u3057\u305FGoogle Cloud\u97F3\u58F0\u306E\u30D7\u30EC\u30D3\u30E5\u30FC\u3067\u3059\u3002",
    ko: "\uC548\uB155\uD558\uC138\uC694! CloudRead\uC5D0\uC11C \uC120\uD0DD\uD55C Google Cloud \uC74C\uC131\uC758 \uBBF8\uB9AC\uB4E3\uAE30\uC785\uB2C8\uB2E4.",
    zh: "\u4F60\u597D\uFF01\u8FD9\u662F\u60A8\u5728 CloudRead \u4E2D\u9009\u62E9\u7684 Google Cloud \u8BED\u97F3\u9884\u89C8\u3002",
    nl: "Hallo! Dit is een voorbeeld van uw geselecteerde Google Cloud-stem in CloudRead.",
    ru: "\u041F\u0440\u0438\u0432\u0435\u0442! \u042D\u0442\u043E \u043F\u0440\u0435\u0434\u0432\u0430\u0440\u0438\u0442\u0435\u043B\u044C\u043D\u043E\u0435 \u043F\u0440\u043E\u0441\u043B\u0443\u0448\u0438\u0432\u0430\u043D\u0438\u0435 \u0432\u044B\u0431\u0440\u0430\u043D\u043D\u043E\u0433\u043E \u0433\u043E\u043B\u043E\u0441\u0430 Google Cloud \u0432 CloudRead.",
    ar: "\u0645\u0631\u062D\u0628\u064B\u0627! \u0647\u0630\u0647 \u0645\u0639\u0627\u064A\u0646\u0629 \u0644\u0635\u0648\u062A Google Cloud \u0627\u0644\u0630\u064A \u0627\u062E\u062A\u0631\u062A\u0647 \u0641\u064A CloudRead.",
    hi: "\u0928\u092E\u0938\u094D\u0924\u0947! \u092F\u0939 CloudRead \u092E\u0947\u0902 \u0906\u092A\u0915\u0940 \u091A\u0941\u0928\u0940 \u0939\u0941\u0908 Google Cloud \u0906\u0935\u093E\u091C\u093C \u0915\u093E \u092A\u094D\u0930\u0940\u0935\u094D\u092F\u0942 \u0939\u0948\u0964",
    pl: "Cze\u015B\u0107! To jest podgl\u0105d wybranego g\u0142osu Google Cloud w CloudRead.",
    sv: "Hej! Detta \u00E4r en f\u00F6rhandsvisning av din valda Google Cloud-r\u00F6st i CloudRead.",
    tr: "Merhaba! Bu, CloudRead uygulamas\u0131nda se\u00E7ti\u011Finiz Google Cloud sesinin \u00F6nizlemesidir."
  };
  return samples[base] || samples.en;
}