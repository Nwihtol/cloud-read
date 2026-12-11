import {
  getVoiceSubLabel,
  voiceSupportsPitch
} from "./tts.js";

import {
  getQuotaBucketId,
  getBucketUsageSummary
} from "./quota.js";

const els = {
  statusBadge: document.getElementById("statusBadge"),
  pageTitle: document.getElementById("pageTitle"),
  charCounter: document.getElementById("charCounter"),
  rereadBtn: document.getElementById("rereadBtn"),
  settingsBtn: document.getElementById("settingsBtn"),
  alertBanner: document.getElementById("alertBanner"),
  alertText: document.getElementById("alertText"),
  alertActionBtn: document.getElementById("alertActionBtn"),
  sourceLabel: document.getElementById("sourceLabel"),
  progressLabel: document.getElementById("progressLabel"),
  transcriptList: document.getElementById("transcriptList"),
  rewindBtn: document.getElementById("rewindBtn"),
  playPauseBtn: document.getElementById("playPauseBtn"),
  playIcon: document.getElementById("playIcon"),
  pauseIcon: document.getElementById("pauseIcon"),
  loadingSpinner: document.getElementById("loadingSpinner"),
  forwardBtn: document.getElementById("forwardBtn"),
  stopBtn: document.getElementById("stopBtn"),
  voiceSelect: document.getElementById("voiceSelect"),
  voiceTierBadge: document.getElementById("voiceTierBadge"),
  quotaMeter: document.getElementById("quotaMeter"),
  quotaBucketLabel: document.getElementById("quotaBucketLabel"),
  quotaUsageText: document.getElementById("quotaUsageText"),
  quotaBarFill: document.getElementById("quotaBarFill"),
  speedSlider: document.getElementById("speedSlider"),
  speedValue: document.getElementById("speedValue"),
  pitchControlRow: document.getElementById("pitchControlRow"),
  pitchSlider: document.getElementById("pitchSlider"),
  pitchValue: document.getElementById("pitchValue"),
  volumeSlider: document.getElementById("volumeSlider"),
  volumeValue: document.getElementById("volumeValue")
};

let currentState = null;
let renderedChunksSignature = "";
let renderedVoicesSignature = "";
let lastScrolledIndex = -1;
let initialAutoStartChecked = false;
let isFirstRender = true;

function sendBg(message) {
  return browser.runtime.sendMessage(message);
}

function buildChunksSignature(chunks) {
  if (!chunks || chunks.length === 0) return "";
  return `${chunks.length}|${chunks[0]}|${chunks[chunks.length - 1]}`;
}

function buildVoicesSignature(voices, favorites) {
  return `${voices?.length || 0}|${(favorites || []).join(",")}`;
}

function formatCompactCount(num) {
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  if (num >= 10_000) {
    return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  }
  return num.toLocaleString();
}

function formatPitch(val) {
  const num = Number(val) || 0;
  return num > 0 ? `+${num.toFixed(1)}` : num.toFixed(1);
}

function renderQuotaMeter(state) {
  const selectedVoice = state.settings?.voiceName || "";
  if (!selectedVoice || !state.monthlyUsage || !state.quotaConfig) {
    els.quotaBucketLabel.textContent = "Monthly Quota";
    els.quotaUsageText.textContent = "Select a voice";
    els.quotaUsageText.className = "quota-usage-text";
    els.quotaBarFill.style.width = "0%";
    els.quotaBarFill.className = "quota-bar-fill quota-ok";
    return;
  }

  const bucketId = getQuotaBucketId(selectedVoice);
  const summary = getBucketUsageSummary(bucketId, state.monthlyUsage, state.quotaConfig);
  const month = state.monthlyUsage.month || "";

  els.quotaBucketLabel.textContent = `${summary.shortLabel} (${month})`;

  if (summary.effectiveCap === 0 && summary.hardStopEnabled) {
    els.quotaUsageText.textContent = "Blocked (0 cap)";
    els.quotaUsageText.className = "quota-usage-text text-danger";
    els.quotaBarFill.style.width = "100%";
    els.quotaBarFill.className = "quota-bar-fill quota-danger";
    els.quotaMeter.title =
      `${summary.label} has a monthly cap of 0 characters (Hard Stop active). Switch to a free tier voice or raise the cap in Settings.`;
    return;
  }

  const pctDisplay = summary.effectiveCap > 0 ? Math.min(999, summary.percentOfCap) : 0;
  const pctStr = pctDisplay < 10 && pctDisplay > 0 ? pctDisplay.toFixed(1) : Math.round(pctDisplay);
  const capLabel = summary.effectiveCap > 0 ? formatCompactCount(summary.effectiveCap) : "\u221E";

  els.quotaUsageText.textContent = `${formatCompactCount(summary.used)} / ${capLabel} (${pctStr}%)`;

  const barWidth = Math.max(0, Math.min(100, summary.percentOfCap));
  els.quotaBarFill.style.width = `${barWidth}%`;

  if (summary.isBlocked || summary.percentOfCap >= 100) {
    els.quotaUsageText.className = "quota-usage-text text-danger";
    els.quotaBarFill.className = "quota-bar-fill quota-danger";
  } else if (summary.isWarning) {
    els.quotaUsageText.className = "quota-usage-text text-warn";
    els.quotaBarFill.className = "quota-bar-fill quota-warn";
  } else {
    els.quotaUsageText.className = "quota-usage-text";
    els.quotaBarFill.className = "quota-bar-fill quota-ok";
  }

  els.quotaMeter.title =
    `${summary.label} (${month} UTC): ${summary.used.toLocaleString()} used / ` +
    `${summary.effectiveCap.toLocaleString()} safety cap ` +
    `(${state.quotaConfig.safetyCutoffPercent}% of ${summary.limit.toLocaleString()} limit). ` +
    `Click to manage quota in Settings.`;
}

function renderVoiceDropdown(state) {
  const voices = state.voices || [];
  const favorites = state.settings?.favorites || [];
  const selectedVoice = state.settings?.voiceName || "";
  const sig = buildVoicesSignature(voices, favorites);

  if (sig !== renderedVoicesSignature) {
    renderedVoicesSignature = sig;
    els.voiceSelect.textContent = "";

    if (voices.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = state.settings?.apiKey
        ? "No voices loaded \u2014 open Settings to load"
        : "Configure API key in Settings\u2026";
      els.voiceSelect.appendChild(opt);
      els.voiceSelect.disabled = true;
    } else {
      els.voiceSelect.disabled = false;
      const favSet = new Set(favorites);
      const favVoices = voices.filter((v) => favSet.has(v.name));
      const otherVoices = voices.filter((v) => !favSet.has(v.name));

      const appendGroup = (label, list) => {
        if (!list.length) return;
        const group = document.createElement("optgroup");
        group.label = label;
        for (const v of list) {
          const opt = document.createElement("option");
          opt.value = v.name;
          opt.textContent = `${v.name} \u00B7 ${v.subLabel} (${v.primaryLang})`;
          group.appendChild(opt);
        }
        els.voiceSelect.appendChild(group);
      };

      if (favVoices.length > 0) {
        appendGroup("\u2605 Favorites", favVoices);
        appendGroup("All Google Voices", otherVoices);
      } else {
        appendGroup("All Google Voices", voices);
      }
    }
  }

  if (selectedVoice && els.voiceSelect.value !== selectedVoice) {
    els.voiceSelect.value = selectedVoice;
  }

  if (selectedVoice) {
    const label = getVoiceSubLabel(selectedVoice);
    els.voiceTierBadge.textContent = label;
    els.voiceTierBadge.classList.remove("hidden");

    const supportsPitch = voiceSupportsPitch(selectedVoice);
    els.pitchSlider.disabled = !supportsPitch;
    els.pitchControlRow.classList.toggle("disabled", !supportsPitch);
    if (!supportsPitch) {
      els.pitchControlRow.title = `${label} voices do not support pitch adjustment in Google Cloud TTS.`;
      els.pitchValue.textContent = "N/A";
    } else {
      els.pitchControlRow.title = "Adjust voice pitch in semitones";
      els.pitchValue.textContent = formatPitch(state.settings.pitch);
    }
  } else {
    els.voiceTierBadge.classList.add("hidden");
    els.pitchSlider.disabled = false;
    els.pitchControlRow.classList.remove("disabled");
    els.pitchControlRow.title = "Adjust voice pitch in semitones";
  }

  renderQuotaMeter(state);
}

function renderTranscript(state) {
  const chunks = state.chunks || [];
  const sig = buildChunksSignature(chunks);

  if (sig !== renderedChunksSignature) {
    renderedChunksSignature = sig;
    lastScrolledIndex = -1;
    els.transcriptList.textContent = "";

    if (chunks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "transcript-empty";

      const p1 = document.createElement("p");
      p1.textContent = "Highlight text on any page or press Play to listen.";
      const p2 = document.createElement("p");
      p2.className = "shortcut-hint";
      p2.textContent = "Shortcuts: Alt+P Play/Pause \u00B7 Alt+O Stop \u00B7 Alt+, / Alt+. Skip";

      empty.appendChild(p1);
      empty.appendChild(p2);
      els.transcriptList.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      chunks.forEach((sentence, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "sentence-item";
        btn.dataset.index = String(idx);
        btn.textContent = sentence;
        frag.appendChild(btn);
      });
      els.transcriptList.appendChild(frag);
    }
  }

  const items = els.transcriptList.querySelectorAll(".sentence-item");
  let activeEl = null;
  items.forEach((item, idx) => {
    const isActive = idx === state.currentIndex;
    item.classList.toggle("active", isActive);
    if (isActive) activeEl = item;
  });

  if (activeEl && state.currentIndex !== lastScrolledIndex) {
    lastScrolledIndex = state.currentIndex;
    activeEl.scrollIntoView({
      behavior: isFirstRender ? "auto" : "smooth",
      block: "nearest"
    });
  }
}

function renderState(state) {
  if (!state) return;
  currentState = state;

  const statusLabels = {
    idle: "Ready",
    loading: "Buffering\u2026",
    playing: "Playing",
    paused: "Paused",
    error: state.quotaBlocked ? "Cap Reached" : "Error"
  };
  els.statusBadge.textContent = statusLabels[state.status] || "Ready";
  els.statusBadge.className = `status-badge status-${state.status}`;

  const titleText = state.title || "Click Play to read this page";
  els.pageTitle.textContent = titleText;
  els.pageTitle.title = titleText;
  els.charCounter.textContent = `${(state.sessionCharCount || 0).toLocaleString()} chars`;

  const total = state.chunks?.length || 0;
  const activePos = state.currentIndex >= 0 ? state.currentIndex + 1 : 0;
  els.sourceLabel.textContent = state.isSelection ? "Selected Text" : "Page Transcript";
  els.progressLabel.textContent = `${activePos} / ${total}`;

  const missingKey = !state.settings?.apiKey?.trim();
  if (state.error) {
    els.alertText.textContent = state.error;
    els.alertBanner.classList.remove("hidden");
    const needsSettings =
      missingKey ||
      state.quotaBlocked ||
      state.error.toLowerCase().includes("api key") ||
      state.error.toLowerCase().includes("settings");
    els.alertActionBtn.textContent = state.quotaBlocked ? "Manage Cap" : "Open Settings";
    els.alertActionBtn.classList.toggle("hidden", !needsSettings);
  } else if (missingKey) {
    els.alertText.textContent = "Add your Google Cloud Text-to-Speech API key to begin.";
    els.alertBanner.classList.remove("hidden");
    els.alertActionBtn.textContent = "Open Settings";
    els.alertActionBtn.classList.remove("hidden");
  } else {
    els.alertBanner.classList.add("hidden");
  }

  const isPlaying = state.status === "playing";
  const isLoading = state.status === "loading";
  const isPaused = state.status === "paused";
  const hasChunks = total > 0;

  els.playIcon.classList.toggle("hidden", isPlaying || isLoading);
  els.pauseIcon.classList.toggle("hidden", !isPlaying);
  els.loadingSpinner.classList.toggle("hidden", !isLoading);

  els.rewindBtn.disabled = !hasChunks || state.currentIndex <= 0;
  els.forwardBtn.disabled = !hasChunks || state.currentIndex < 0 || state.currentIndex >= total - 1;
  els.stopBtn.disabled = !(isPlaying || isLoading || isPaused);

  const speed = Number(state.settings?.speed ?? 1.0);
  const pitch = Number(state.settings?.pitch ?? 0.0);
  const volume = Number(state.settings?.volume ?? 1.0);

  if (document.activeElement !== els.speedSlider) {
    els.speedSlider.value = String(speed);
  }
  els.speedValue.textContent = `${speed.toFixed(2)}x`;

  if (document.activeElement !== els.pitchSlider) {
    els.pitchSlider.value = String(pitch);
  }

  if (document.activeElement !== els.volumeSlider) {
    els.volumeSlider.value = String(volume);
  }
  els.volumeValue.textContent = `${Math.round(volume * 100)}%`;

  renderVoiceDropdown(state);
  renderTranscript(state);

  isFirstRender = false;

  if (!initialAutoStartChecked) {
    initialAutoStartChecked = true;
    if (
      state.status === "idle" &&
      state.settings?.autoStartOnPopup &&
      !missingKey
    ) {
      sendBg({ type: "READ_ACTIVE_TAB", mode: "auto" }).catch(() => {});
    }
  }
}

els.playPauseBtn.addEventListener("click", () => {
  sendBg({ type: "TOGGLE_PLAY" });
});

els.stopBtn.addEventListener("click", () => {
  sendBg({ type: "STOP" });
});

els.rewindBtn.addEventListener("click", () => {
  sendBg({ type: "REWIND" });
});

els.forwardBtn.addEventListener("click", () => {
  sendBg({ type: "FORWARD" });
});

els.rereadBtn.addEventListener("click", () => {
  sendBg({ type: "READ_ACTIVE_TAB", mode: "auto" });
});

els.settingsBtn.addEventListener("click", () => {
  browser.runtime.openOptionsPage();
  window.close();
});

els.alertActionBtn.addEventListener("click", () => {
  browser.runtime.openOptionsPage();
  window.close();
});

els.quotaMeter.addEventListener("click", () => {
  browser.runtime.openOptionsPage();
  window.close();
});

els.transcriptList.addEventListener("click", (event) => {
  const btn = event.target.closest(".sentence-item");
  if (!btn) return;
  const idx = Number(btn.dataset.index);
  if (Number.isInteger(idx)) {
    sendBg({ type: "JUMP_TO_CHUNK", index: idx });
  }
});

els.voiceSelect.addEventListener("change", () => {
  const voiceName = els.voiceSelect.value;
  if (!voiceName) return;
  sendBg({ type: "UPDATE_SETTINGS", settings: { voiceName } });
});

els.speedSlider.addEventListener("input", () => {
  const speed = Number(els.speedSlider.value);
  els.speedValue.textContent = `${speed.toFixed(2)}x`;
  sendBg({ type: "UPDATE_SETTINGS", settings: { speed } });
});

els.pitchSlider.addEventListener("input", () => {
  const pitch = Number(els.pitchSlider.value);
  els.pitchValue.textContent = formatPitch(pitch);
});

els.pitchSlider.addEventListener("change", () => {
  const pitch = Number(els.pitchSlider.value);
  sendBg({ type: "UPDATE_SETTINGS", settings: { pitch } });
});

els.volumeSlider.addEventListener("input", () => {
  const volume = Number(els.volumeSlider.value);
  els.volumeValue.textContent = `${Math.round(volume * 100)}%`;
  sendBg({ type: "UPDATE_SETTINGS", settings: { volume } });
});

const port = browser.runtime.connect({ name: "popup" });
port.onMessage.addListener((msg) => {
  if (msg?.type === "STATE_UPDATE") {
    renderState(msg.state);
  }
});

sendBg({ type: "GET_STATE" })
  .then((res) => {
    if (res?.ok && res.state) {
      renderState(res.state);
    }
  })
  .catch((err) => {
    console.error("[CloudRead] Failed to load popup state:", err);
  });