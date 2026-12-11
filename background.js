import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  loadVoicesCache,
  synthesizeGoogleTTS,
  splitBlocksIntoChunks,
  pickDefaultVoice
} from "./tts.js";

import {
  QUOTA_STORAGE_KEYS,
  DEFAULT_QUOTA_CONFIG,
  loadQuotaConfig,
  loadMonthlyUsage
} from "./quota.js";

const PREFETCH_COUNT = 2;
const MENU_READ_SELECTION = "cloudread-read-selection";
const MENU_READ_PAGE = "cloudread-read-page";

// Native Firefox MV3 Event Page audio element (no offscreen document needed)
const audio = new Audio();
audio.preload = "auto";
audio.preservesPitch = true;
if ("mozPreservesPitch" in audio) {
  audio.mozPreservesPitch = true;
}

const audioCache = new Map();
const inFlightRequests = new Map();
const popupPorts = new Set();

let initialized = false;
let activeAbortController = null;
let playbackToken = 0;
let activeSynthesizedRate = 1.0;

const state = {
  status: "idle",
  title: "",
  url: "",
  isSelection: false,
  chunks: [],
  currentIndex: -1,
  bufferingIndex: -1,
  sessionCharCount: 0,
  error: null,
  quotaBlocked: false,
  settings: { ...DEFAULT_SETTINGS },
  voices: [],
  voicesUpdatedAt: 0,
  quotaConfig: { ...DEFAULT_QUOTA_CONFIG },
  monthlyUsage: null
};

async function ensureInitialized() {
  if (initialized) return;
  await reloadFromStorage();
  initialized = true;
}

async function reloadFromStorage() {
  const [settings, voicesCache, quotaConfig, monthlyUsage] = await Promise.all([
    loadSettings(),
    loadVoicesCache(),
    loadQuotaConfig(),
    loadMonthlyUsage()
  ]);

  state.settings = settings;
  state.voices = voicesCache.voices;
  state.voicesUpdatedAt = voicesCache.updatedAt;
  state.quotaConfig = quotaConfig;
  state.monthlyUsage = monthlyUsage;

  if (!state.settings.voiceName && state.voices.length > 0) {
    const defaultVoice = pickDefaultVoice(state.voices);
    if (defaultVoice) {
      state.settings = await saveSettings({ voiceName: defaultVoice });
    }
  }

  audio.volume = clampVolume(state.settings.volume);
}

async function refreshQuotaState() {
  const [quotaConfig, monthlyUsage] = await Promise.all([
    loadQuotaConfig(),
    loadMonthlyUsage()
  ]);
  state.quotaConfig = quotaConfig;
  state.monthlyUsage = monthlyUsage;
}

function clampVolume(v) {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
}

function applyLivePlaybackRate() {
  const targetSpeed = Number.isFinite(state.settings.speed) ? state.settings.speed : 1.0;
  const baseRate = activeSynthesizedRate > 0 ? activeSynthesizedRate : 1.0;
  const ratio = Math.max(0.25, Math.min(4.0, targetSpeed / baseRate));
  audio.playbackRate = ratio;
}

function getPublicState() {
  return {
    status: state.status,
    title: state.title,
    url: state.url,
    isSelection: state.isSelection,
    chunks: state.chunks,
    currentIndex: state.currentIndex,
    bufferingIndex: state.bufferingIndex,
    sessionCharCount: state.sessionCharCount,
    error: state.error,
    quotaBlocked: state.quotaBlocked,
    settings: state.settings,
    voices: state.voices,
    voicesUpdatedAt: state.voicesUpdatedAt,
    quotaConfig: state.quotaConfig,
    monthlyUsage: state.monthlyUsage
  };
}

function updateBadge() {
  let text = "";
  let color = "#2563eb";
  if (state.status === "playing") {
    text = "\u25B6";
    color = "#2563eb";
  } else if (state.status === "paused") {
    text = "\u275A\u275A";
    color = "#d97706";
  } else if (state.status === "loading") {
    text = "\u2026";
    color = "#6366f1";
  } else if (state.status === "error") {
    text = "!";
    color = "#dc2626";
  }

  browser.action.setBadgeText({ text }).catch(() => {});
  if (text) {
    browser.action.setBadgeBackgroundColor({ color }).catch(() => {});
  }
}

function broadcastState() {
  updateBadge();
  const snapshot = getPublicState();
  for (const port of popupPorts) {
    try {
      port.postMessage({ type: "STATE_UPDATE", state: snapshot });
    } catch {
      popupPorts.delete(port);
    }
  }
}

function abortInFlight() {
  if (activeAbortController) {
    try {
      activeAbortController.abort();
    } catch {
      // Ignore abort errors
    }
    activeAbortController = null;
  }
  inFlightRequests.clear();
}

function clearAudioCache() {
  for (const entry of audioCache.values()) {
    if (entry?.blobUrl) {
      URL.revokeObjectURL(entry.blobUrl);
    }
  }
  audioCache.clear();
}

function resolveSelectedLanguageCode() {
  const voiceName = state.settings.voiceName;
  if (!voiceName) return "en-US";
  const match = state.voices.find((v) => v.name === voiceName);
  if (match?.primaryLang) return match.primaryLang;
  const parts = voiceName.split("-");
  if (parts.length >= 2) return `${parts[0]}-${parts[1]}`;
  return "en-US";
}

async function handleQuotaHardStop(err) {
  playbackToken += 1;
  abortInFlight();

  audio.pause();
  audio.removeAttribute("src");
  audio.load();

  state.status = "error";
  state.currentIndex = -1;
  state.bufferingIndex = -1;
  state.quotaBlocked = true;
  state.error =
    err?.message ||
    "Free tier limit reached for this voice tier. Switch to another free voice tier or adjust your cap in Settings.";

  await refreshQuotaState();
  broadcastState();
}

async function ensureChunkAudio(index, token, signal) {
  if (index < 0 || index >= state.chunks.length) {
    throw new Error("Chunk index out of bounds.");
  }

  if (audioCache.has(index)) {
    return audioCache.get(index);
  }

  if (inFlightRequests.has(index)) {
    return inFlightRequests.get(index);
  }

  const text = state.chunks[index];
  const voiceName = state.settings.voiceName;
  const languageCode = resolveSelectedLanguageCode();

  const requestPromise = (async () => {
    const result = await synthesizeGoogleTTS({
      apiKey: state.settings.apiKey,
      text,
      voiceName,
      languageCode,
      speed: state.settings.speed,
      pitch: state.settings.pitch,
      signal
    });

    const blobUrl = URL.createObjectURL(result.audioBlob);

    if (token !== playbackToken || signal.aborted) {
      URL.revokeObjectURL(blobUrl);
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    const entry = {
      blobUrl,
      synthesizedRate: result.synthesizedRate
    };
    audioCache.set(index, entry);
    state.sessionCharCount += result.charCount;
    await refreshQuotaState();
    broadcastState();
    return entry;
  })();

  inFlightRequests.set(index, requestPromise);

  try {
    return await requestPromise;
  } finally {
    if (inFlightRequests.get(index) === requestPromise) {
      inFlightRequests.delete(index);
    }
  }
}

function prefetchAhead(currentIndex, token, signal) {
  for (let offset = 1; offset <= PREFETCH_COUNT; offset++) {
    const nextIdx = currentIndex + offset;
    if (nextIdx >= state.chunks.length) break;
    if (audioCache.has(nextIdx) || inFlightRequests.has(nextIdx)) continue;

    ensureChunkAudio(nextIdx, token, signal).catch((err) => {
      if (err?.name === "QuotaExceededError") {
        if (token === playbackToken) {
          handleQuotaHardStop(err);
        }
        return;
      }
      if (err?.name !== "AbortError") {
        console.warn(`[CloudRead] Prefetch failed for chunk ${nextIdx}:`, err.message);
      }
    });
  }
}

async function playChunk(index) {
  if (index < 0 || index >= state.chunks.length) {
    stopPlayback({ preserveTranscript: true });
    return;
  }

  if (!state.settings.apiKey?.trim()) {
    state.status = "error";
    state.quotaBlocked = false;
    state.error = "Google Cloud API key is not configured. Open Settings to add your key.";
    broadcastState();
    return;
  }

  playbackToken += 1;
  const myToken = playbackToken;

  audio.pause();

  if (!activeAbortController || activeAbortController.signal.aborted) {
    activeAbortController = new AbortController();
  }
  const signal = activeAbortController.signal;

  state.currentIndex = index;
  state.error = null;
  state.quotaBlocked = false;

  const isCached = audioCache.has(index);
  if (!isCached) {
    state.status = "loading";
    state.bufferingIndex = index;
    broadcastState();
  }

  try {
    const entry = await ensureChunkAudio(index, myToken, signal);
    if (myToken !== playbackToken) return;

    state.bufferingIndex = -1;
    activeSynthesizedRate = entry.synthesizedRate;
    audio.src = entry.blobUrl;
    audio.volume = clampVolume(state.settings.volume);
    applyLivePlaybackRate();

    prefetchAhead(index, myToken, signal);

    await audio.play();
    if (myToken !== playbackToken) return;

    state.status = "playing";
    broadcastState();
  } catch (err) {
    if (err?.name === "AbortError" || myToken !== playbackToken) {
      return;
    }
    if (err?.name === "QuotaExceededError") {
      await handleQuotaHardStop(err);
      return;
    }
    state.status = "error";
    state.bufferingIndex = -1;
    state.quotaBlocked = false;
    state.error = err?.message || "Playback failed.";
    broadcastState();
  }
}

function stopPlayback({ preserveTranscript = true } = {}) {
  playbackToken += 1;
  abortInFlight();

  audio.pause();
  audio.removeAttribute("src");
  audio.load();

  state.status = "idle";
  state.currentIndex = -1;
  state.bufferingIndex = -1;
  state.error = null;
  state.quotaBlocked = false;

  if (!preserveTranscript) {
    clearAudioCache();
    state.chunks = [];
    state.title = "";
    state.url = "";
    state.isSelection = false;
  }

  broadcastState();
}

function pausePlayback() {
  if (state.status === "playing") {
    audio.pause();
    state.status = "paused";
    broadcastState();
  } else if (state.status === "loading") {
    playbackToken += 1;
    abortInFlight();
    state.status = "paused";
    state.bufferingIndex = -1;
    broadcastState();
  }
}

async function resumePlayback() {
  if (state.status !== "paused") return;
  if (state.currentIndex < 0 || state.currentIndex >= state.chunks.length) {
    if (state.chunks.length > 0) {
      await playChunk(0);
    }
    return;
  }

  const cached = audioCache.get(state.currentIndex);
  if (cached && audio.src === cached.blobUrl && !audio.ended) {
    try {
      activeSynthesizedRate = cached.synthesizedRate;
      audio.volume = clampVolume(state.settings.volume);
      applyLivePlaybackRate();
      if (!activeAbortController || activeAbortController.signal.aborted) {
        activeAbortController = new AbortController();
      }
      prefetchAhead(state.currentIndex, playbackToken, activeAbortController.signal);
      await audio.play();
      state.status = "playing";
      state.error = null;
      state.quotaBlocked = false;
      broadcastState();
      return;
    } catch {
      // Fallback to fresh playChunk
    }
  }

  await playChunk(state.currentIndex);
}

async function startReadingBlocks({ title, url, isSelection, blocks }) {
  await ensureInitialized();
  await refreshQuotaState();

  playbackToken += 1;
  abortInFlight();
  clearAudioCache();

  audio.pause();
  audio.removeAttribute("src");
  audio.load();

  const chunks = splitBlocksIntoChunks(blocks, 1200);
  state.title = title || "Untitled Page";
  state.url = url || "";
  state.isSelection = Boolean(isSelection);
  state.chunks = chunks;
  state.currentIndex = -1;
  state.bufferingIndex = -1;
  state.error = null;
  state.quotaBlocked = false;

  if (chunks.length === 0) {
    state.status = "error";
    state.error = isSelection
      ? "No readable text found in the current selection."
      : "No readable text could be extracted from this page.";
    broadcastState();
    return;
  }

  if (!state.settings.apiKey?.trim()) {
    state.status = "error";
    state.error = "Set your Google Cloud API key in Settings to start reading.";
    broadcastState();
    return;
  }

  activeAbortController = new AbortController();
  await playChunk(0);
}

async function extractAndReadTab(tabId, mode = "auto") {
  await ensureInitialized();

  let targetTabId = tabId;
  let targetTab = null;

  if (!targetTabId) {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    targetTab = tabs[0];
    targetTabId = targetTab?.id;
  } else {
    targetTab = await browser.tabs.get(targetTabId).catch(() => null);
  }

  if (!targetTabId) {
    state.status = "error";
    state.quotaBlocked = false;
    state.error = "No active browser tab found.";
    broadcastState();
    return;
  }

  const tabUrl = targetTab?.url || "";
  if (
    tabUrl.startsWith("about:") ||
    tabUrl.startsWith("moz-extension:") ||
    tabUrl.startsWith("view-source:")
  ) {
    state.status = "error";
    state.quotaBlocked = false;
    state.error = "Firefox restricts extensions from reading internal browser pages.";
    broadcastState();
    return;
  }

  try {
    await browser.scripting.executeScript({
      target: { tabId: targetTabId },
      files: ["content.js"]
    });

    const results = await browser.scripting.executeScript({
      target: { tabId: targetTabId },
      func: (extractMode) => {
        if (typeof window.__cloudReadExtract === "function") {
          return window.__cloudReadExtract(extractMode);
        }
        return null;
      },
      args: [mode]
    });

    const extracted = results?.[0]?.result;
    if (!extracted) {
      throw new Error("Could not extract content from this page.");
    }

    await startReadingBlocks(extracted);
  } catch (err) {
    state.status = "error";
    state.quotaBlocked = false;
    state.error =
      err?.message?.includes("Missing host permission") ||
      err?.message?.includes("cannot be scripted")
        ? "Cannot read content from this protected page."
        : err?.message || "Failed to extract text from the current page.";
    broadcastState();
  }
}

async function jumpToChunk(index) {
  await ensureInitialized();
  if (state.chunks.length === 0) return;

  const clamped = Math.max(0, Math.min(state.chunks.length - 1, index));
  abortInFlight();
  activeAbortController = new AbortController();
  await playChunk(clamped);
}

async function rewindSentence() {
  await ensureInitialized();
  if (state.chunks.length === 0) return;
  const target = state.currentIndex <= 0 ? 0 : state.currentIndex - 1;
  await jumpToChunk(target);
}

async function forwardSentence() {
  await ensureInitialized();
  if (state.chunks.length === 0) return;
  if (state.currentIndex + 1 >= state.chunks.length) {
    stopPlayback({ preserveTranscript: true });
    return;
  }
  await jumpToChunk(state.currentIndex + 1);
}

async function togglePlayPause() {
  await ensureInitialized();

  if (state.status === "playing" || state.status === "loading") {
    pausePlayback();
    return;
  }

  if (state.status === "paused") {
    await resumePlayback();
    return;
  }

  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];
  if (
    state.chunks.length > 0 &&
    activeTab?.url &&
    activeTab.url === state.url &&
    !state.isSelection &&
    (state.status === "idle" || state.quotaBlocked)
  ) {
    activeAbortController = new AbortController();
    await playChunk(0);
    return;
  }

  await extractAndReadTab(activeTab?.id, "auto");
}

async function handleUpdateSettings(partial) {
  await ensureInitialized();
  const prevVoice = state.settings.voiceName;
  const prevPitch = state.settings.pitch;

  state.settings = await saveSettings(partial);

  if ("volume" in partial) {
    audio.volume = clampVolume(state.settings.volume);
  }

  if ("speed" in partial) {
    applyLivePlaybackRate();
  }

  const voiceChanged = "voiceName" in partial && partial.voiceName !== prevVoice;
  const pitchChanged = "pitch" in partial && Number(partial.pitch) !== Number(prevPitch);

  if (voiceChanged || pitchChanged) {
    const wasPlayingOrLoading = state.status === "playing" || state.status === "loading";
    const resumeIdx = state.currentIndex;

    if (voiceChanged && state.quotaBlocked) {
      state.quotaBlocked = false;
      state.error = null;
      state.status = "idle";
    }

    abortInFlight();
    clearAudioCache();

    if (wasPlayingOrLoading && resumeIdx >= 0 && resumeIdx < state.chunks.length) {
      activeAbortController = new AbortController();
      await playChunk(resumeIdx);
      return;
    }
  }

  await refreshQuotaState();
  broadcastState();
}

audio.addEventListener("ended", () => {
  if (state.status !== "playing") return;
  const nextIndex = state.currentIndex + 1;
  if (nextIndex < state.chunks.length) {
    playChunk(nextIndex);
  } else {
    stopPlayback({ preserveTranscript: true });
  }
});

audio.addEventListener("error", () => {
  if (!audio.src || state.status === "idle") return;
  state.status = "error";
  state.bufferingIndex = -1;
  state.quotaBlocked = false;
  state.error = "Audio playback error occurred.";
  broadcastState();
});

browser.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[QUOTA_STORAGE_KEYS.CONFIG] || changes[QUOTA_STORAGE_KEYS.USAGE]) {
    await ensureInitialized();
    await refreshQuotaState();
    broadcastState();
  }
});

if (browser.notifications?.onClicked) {
  browser.notifications.onClicked.addListener((notificationId) => {
    if (notificationId.startsWith("cloudread-quota-")) {
      browser.runtime.openOptionsPage().catch(() => {});
      browser.notifications.clear(notificationId).catch(() => {});
    }
  });
}

async function registerContextMenus() {
  try {
    await browser.contextMenus.removeAll();
    browser.contextMenus.create({
      id: MENU_READ_SELECTION,
      title: "Read Aloud selected text",
      contexts: ["selection"]
    });
    browser.contextMenus.create({
      id: MENU_READ_PAGE,
      title: "Read Aloud this page",
      contexts: ["page", "frame"]
    });
  } catch (err) {
    console.warn("[CloudRead] Context menu setup failed:", err);
  }
}

browser.runtime.onInstalled.addListener(() => {
  registerContextMenus();
});

browser.runtime.onStartup.addListener(() => {
  registerContextMenus();
});

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  await ensureInitialized();
  if (info.menuItemId === MENU_READ_SELECTION) {
    if (info.selectionText && info.selectionText.trim()) {
      const blocks = info.selectionText
        .trim()
        .split(/\n{1,}/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      await startReadingBlocks({
        title: tab?.title || "Selected Text",
        url: tab?.url || "",
        isSelection: true,
        blocks
      });
    } else if (tab?.id) {
      await extractAndReadTab(tab.id, "selection");
    }
  } else if (info.menuItemId === MENU_READ_PAGE) {
    await extractAndReadTab(tab?.id, "page");
  }
});

browser.commands.onCommand.addListener(async (command) => {
  await ensureInitialized();
  switch (command) {
    case "toggle-play":
      await togglePlayPause();
      break;
    case "stop":
      stopPlayback({ preserveTranscript: true });
      break;
    case "rewind":
      await rewindSentence();
      break;
    case "forward":
      await forwardSentence();
      break;
    default:
      break;
  }
});

browser.runtime.onConnect.addListener(async (port) => {
  if (port.name !== "popup") return;
  await ensureInitialized();
  await refreshQuotaState();
  popupPorts.add(port);

  port.onDisconnect.addListener(() => {
    popupPorts.delete(port);
  });

  try {
    port.postMessage({ type: "STATE_UPDATE", state: getPublicState() });
  } catch {
    popupPorts.delete(port);
  }
});

browser.runtime.onMessage.addListener((message) => {
  return (async () => {
    await ensureInitialized();

    switch (message?.type) {
      case "GET_STATE":
        await refreshQuotaState();
        return { ok: true, state: getPublicState() };

      case "READ_ACTIVE_TAB":
        await extractAndReadTab(message.tabId, message.mode || "auto");
        return { ok: true, state: getPublicState() };

      case "TOGGLE_PLAY":
        await togglePlayPause();
        return { ok: true, state: getPublicState() };

      case "STOP":
        stopPlayback({ preserveTranscript: true });
        return { ok: true, state: getPublicState() };

      case "REWIND":
        await rewindSentence();
        return { ok: true, state: getPublicState() };

      case "FORWARD":
        await forwardSentence();
        return { ok: true, state: getPublicState() };

      case "JUMP_TO_CHUNK":
        await jumpToChunk(Number(message.index));
        return { ok: true, state: getPublicState() };

      case "UPDATE_SETTINGS":
        await handleUpdateSettings(message.settings || {});
        return { ok: true, state: getPublicState() };

      case "RELOAD_STORAGE":
        await reloadFromStorage();
        if (state.quotaBlocked) {
          state.quotaBlocked = false;
          state.error = null;
          state.status = "idle";
        }
        broadcastState();
        return { ok: true, state: getPublicState() };

      default:
        return { ok: false, error: "Unknown message type." };
    }
  })();
});

ensureInitialized().catch((err) => {
  console.error("[CloudRead] Initialization error:", err);
});