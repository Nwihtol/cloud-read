import {
  VOICE_TIERS,
  loadSettings,
  saveSettings,
  loadVoicesCache,
  saveVoicesCache,
  fetchGoogleVoices,
  synthesizeGoogleTTS,
  pickDefaultVoice,
  getSampleTextForLanguage
} from "./tts.js";

import {
  QUOTA_STORAGE_KEYS,
  QUOTA_BUCKETS,
  DEFAULT_QUOTA_LIMITS,
  loadQuotaConfig,
  saveQuotaConfig,
  loadMonthlyUsage,
  getBucketUsageSummary,
  setManualBucketUsage,
  resetMonthlyBucketUsage
} from "./quota.js";

const els = {
  saveToast: document.getElementById("saveToast"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  toggleKeyBtn: document.getElementById("toggleKeyBtn"),
  testKeyBtn: document.getElementById("testKeyBtn"),
  refreshVoicesBtn: document.getElementById("refreshVoicesBtn"),
  apiStatus: document.getElementById("apiStatus"),
  voicesMeta: document.getElementById("voicesMeta"),
  quotaMonthBadge: document.getElementById("quotaMonthBadge"),
  hardStopCheckbox: document.getElementById("hardStopCheckbox"),
  safetyCutoffInput: document.getElementById("safetyCutoffInput"),
  quotaTableBody: document.getElementById("quotaTableBody"),
  restoreDefaultLimitsBtn: document.getElementById("restoreDefaultLimitsBtn"),
  resetAllQuotaBtn: document.getElementById("resetAllQuotaBtn"),
  activeVoiceSummary: document.getElementById("activeVoiceSummary"),
  defaultSpeed: document.getElementById("defaultSpeed"),
  defaultSpeedVal: document.getElementById("defaultSpeedVal"),
  defaultPitch: document.getElementById("defaultPitch"),
  defaultPitchVal: document.getElementById("defaultPitchVal"),
  defaultVolume: document.getElementById("defaultVolume"),
  defaultVolumeVal: document.getElementById("defaultVolumeVal"),
  autoStartCheckbox: document.getElementById("autoStartCheckbox"),
  voiceSearch: document.getElementById("voiceSearch"),
  languageFilter: document.getElementById("languageFilter"),
  tierFilter: document.getElementById("tierFilter"),
  genderFilter: document.getElementById("genderFilter"),
  favoritesOnlyFilter: document.getElementById("favoritesOnlyFilter"),
  voiceCountLabel: document.getElementById("voiceCountLabel"),
  previewError: document.getElementById("previewError"),
  voiceList: document.getElementById("voiceList")
};

let settings = null;
let quotaConfig = null;
let monthlyUsage = null;
let allVoices = [];
let voicesUpdatedAt = 0;
let toastTimer = null;

const previewAudio = new Audio();
previewAudio.preservesPitch = true;
if ("mozPreservesPitch" in previewAudio) {
  previewAudio.mozPreservesPitch = true;
}
let previewAbortController = null;
let previewBlobUrl = null;
let activePreviewVoice = null;

function showToast(text = "Saved") {
  els.saveToast.textContent = text;
  els.saveToast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.saveToast.classList.add("hidden");
  }, 1800);
}

function showApiStatus(message, type = "ok") {
  els.apiStatus.textContent = message;
  els.apiStatus.className = `status-box ${type === "error" ? "status-error" : "status-ok"}`;
}

function hidePreviewError() {
  els.previewError.classList.add("hidden");
  els.previewError.textContent = "";
}

function showPreviewError(message) {
  els.previewError.textContent = message;
  els.previewError.classList.remove("hidden");
}

function formatPitch(val) {
  const num = Number(val) || 0;
  return num > 0 ? `+${num.toFixed(1)}` : num.toFixed(1);
}

function tierClassName(tier) {
  switch (tier) {
    case "Chirp 3 HD":
      return "tier-chirp3";
    case "Studio":
      return "tier-studio";
    case "Neural2":
      return "tier-neural2";
    case "WaveNet":
      return "tier-wavenet";
    case "Standard":
      return "tier-standard";
    default:
      return "tier-other";
  }
}

async function notifyBackgroundReload() {
  try {
    await browser.runtime.sendMessage({ type: "RELOAD_STORAGE" });
  } catch {
    // Background event page will pick up latest storage on next wake
  }
}

function updateVoicesMeta() {
  if (!allVoices.length) {
    els.voicesMeta.textContent = "No voices cached yet";
    return;
  }
  const dateText = voicesUpdatedAt
    ? new Date(voicesUpdatedAt).toLocaleString()
    : "just now";
  els.voicesMeta.textContent = `${allVoices.length} voices cached \u00B7 updated ${dateText}`;
}

function updateActiveVoiceSummary() {
  els.activeVoiceSummary.textContent = settings?.voiceName
    ? `Selected voice: ${settings.voiceName}`
    : "Selected voice: None";
}

function renderQuotaSection() {
  if (!quotaConfig || !monthlyUsage) return;

  els.quotaMonthBadge.textContent = `Billing cycle: ${monthlyUsage.month} (UTC)`;
  els.hardStopCheckbox.checked = Boolean(quotaConfig.hardStopEnabled);
  if (document.activeElement !== els.safetyCutoffInput) {
    els.safetyCutoffInput.value = String(quotaConfig.safetyCutoffPercent);
  }

  els.quotaTableBody.textContent = "";
  const frag = document.createDocumentFragment();

  for (const bucket of QUOTA_BUCKETS) {
    const summary = getBucketUsageSummary(bucket.id, monthlyUsage, quotaConfig);
    const tr = document.createElement("tr");

    const tdName = document.createElement("td");
    const titleDiv = document.createElement("div");
    titleDiv.className = "bucket-title";
    titleDiv.textContent = bucket.label;
    const descDiv = document.createElement("div");
    descDiv.className = "bucket-desc";
    descDiv.textContent = bucket.description;
    tdName.appendChild(titleDiv);
    tdName.appendChild(descDiv);

    const tdUsage = document.createElement("td");
    tdUsage.className = "usage-cell";

    const numsRow = document.createElement("div");
    numsRow.className = "usage-numbers";

    const usedSpan = document.createElement("span");
    usedSpan.textContent = `${summary.used.toLocaleString()} / ${summary.effectiveCap.toLocaleString()}`;

    const pctSpan = document.createElement("span");
    const pctNum = summary.effectiveCap > 0 ? Math.min(999, summary.percentOfCap) : (summary.hardStopEnabled ? 100 : 0);
    const pctLabel =
      summary.effectiveCap === 0 && summary.hardStopEnabled
        ? "Blocked"
        : `${pctNum < 10 && pctNum > 0 ? pctNum.toFixed(1) : Math.round(pctNum)}%`;
    pctSpan.textContent = pctLabel;
    pctSpan.className = `usage-pct${summary.isBlocked || pctNum >= 100 ? " danger" : summary.isWarning ? " warn" : ""}`;

    numsRow.appendChild(usedSpan);
    numsRow.appendChild(pctSpan);

    const track = document.createElement("div");
    track.className = "progress-track";
    const fill = document.createElement("div");
    const fillWidth = summary.effectiveCap === 0 && summary.hardStopEnabled ? 100 : Math.min(100, summary.percentOfCap);
    fill.style.width = `${fillWidth}%`;
    fill.className = `progress-fill${summary.isBlocked || pctNum >= 100 ? " danger" : summary.isWarning ? " warn" : ""}`;
    track.appendChild(fill);

    tdUsage.appendChild(numsRow);
    tdUsage.appendChild(track);

    const tdLimit = document.createElement("td");
    const limitGroup = document.createElement("div");
    limitGroup.className = "inline-input-group";

    const limitInput = document.createElement("input");
    limitInput.type = "number";
    limitInput.min = "0";
    limitInput.step = "10000";
    limitInput.className = "quota-num-input";
    limitInput.value = String(summary.limit);
    limitInput.setAttribute("aria-label", `Monthly limit for ${bucket.label}`);

    const saveLimitBtn = document.createElement("button");
    saveLimitBtn.type = "button";
    saveLimitBtn.className = "btn btn-secondary btn-sm";
    saveLimitBtn.textContent = "Save";

    const commitLimit = async () => {
      const nextVal = Math.max(0, Math.floor(Number(limitInput.value) || 0));
      quotaConfig = await saveQuotaConfig({
        limits: { [bucket.id]: nextVal }
      });
      await notifyBackgroundReload();
      renderQuotaSection();
      showToast(`Updated ${bucket.shortLabel} limit`);
    };

    saveLimitBtn.addEventListener("click", commitLimit);
    limitInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitLimit();
      }
    });

    limitGroup.appendChild(limitInput);
    limitGroup.appendChild(saveLimitBtn);
    tdLimit.appendChild(limitGroup);

    const tdSync = document.createElement("td");
    const syncGroup = document.createElement("div");
    syncGroup.className = "inline-input-group";

    const syncInput = document.createElement("input");
    syncInput.type = "number";
    syncInput.min = "0";
    syncInput.step = "1";
    syncInput.className = "quota-num-input";
    syncInput.value = String(summary.used);
    syncInput.placeholder = "Console count";
    syncInput.setAttribute("aria-label", `Manual character sync for ${bucket.label}`);

    const syncBtn = document.createElement("button");
    syncBtn.type = "button";
    syncBtn.className = "btn btn-primary btn-sm";
    syncBtn.textContent = "Sync";

    const commitSync = async () => {
      const exactCount = Math.max(0, Math.floor(Number(syncInput.value) || 0));
      monthlyUsage = await setManualBucketUsage(bucket.id, exactCount);
      await notifyBackgroundReload();
      renderQuotaSection();
      showToast(`Synced ${bucket.shortLabel} usage`);
    };

    syncBtn.addEventListener("click", commitSync);
    syncInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitSync();
      }
    });

    syncGroup.appendChild(syncInput);
    syncGroup.appendChild(syncBtn);
    tdSync.appendChild(syncGroup);

    const tdActions = document.createElement("td");
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "btn btn-secondary btn-sm";
    resetBtn.textContent = "Reset";
    resetBtn.title = `Reset ${bucket.label} counter to 0 for ${monthlyUsage.month}`;
    resetBtn.addEventListener("click", async () => {
      monthlyUsage = await resetMonthlyBucketUsage(bucket.id);
      await notifyBackgroundReload();
      renderQuotaSection();
      showToast(`Reset ${bucket.shortLabel}`);
    });
    tdActions.appendChild(resetBtn);

    tr.appendChild(tdName);
    tr.appendChild(tdUsage);
    tr.appendChild(tdLimit);
    tr.appendChild(tdSync);
    tr.appendChild(tdActions);
    frag.appendChild(tr);
  }

  els.quotaTableBody.appendChild(frag);
}

function populateLanguageFilter() {
  const prevValue = els.languageFilter.value || "ALL";
  const langMap = new Map();

  for (const v of allVoices) {
    if (!langMap.has(v.primaryLang)) {
      langMap.set(v.primaryLang, v.languageLabel);
    }
  }

  const sorted = Array.from(langMap.entries()).sort((a, b) =>
    a[1].localeCompare(b[1])
  );

  els.languageFilter.textContent = "";
  const allOpt = document.createElement("option");
  allOpt.value = "ALL";
  allOpt.textContent = `All Languages (${sorted.length})`;
  els.languageFilter.appendChild(allOpt);

  for (const [code, label] of sorted) {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = `${label} (${code})`;
    els.languageFilter.appendChild(opt);
  }

  if (langMap.has(prevValue)) {
    els.languageFilter.value = prevValue;
  } else {
    els.languageFilter.value = "ALL";
  }
}

function stopPreview() {
  if (previewAbortController) {
    previewAbortController.abort();
    previewAbortController = null;
  }
  previewAudio.pause();
  previewAudio.removeAttribute("src");
  previewAudio.load();
  if (previewBlobUrl) {
    URL.revokeObjectURL(previewBlobUrl);
    previewBlobUrl = null;
  }
  activePreviewVoice = null;
  updatePreviewButtonStates();
}

function updatePreviewButtonStates() {
  const buttons = els.voiceList.querySelectorAll(".preview-btn");
  for (const btn of buttons) {
    const isThis = btn.dataset.voice === activePreviewVoice;
    btn.textContent = isThis ? "Stop" : "Preview";
  }
}

async function handlePreviewVoice(voice, buttonEl) {
  hidePreviewError();

  if (activePreviewVoice === voice.name) {
    stopPreview();
    return;
  }

  stopPreview();

  const apiKey = els.apiKeyInput.value.trim() || settings.apiKey;
  if (!apiKey) {
    showPreviewError("Enter your Google Cloud API key first to preview voices.");
    return;
  }

  activePreviewVoice = voice.name;
  buttonEl.disabled = true;
  buttonEl.textContent = "Loading\u2026";

  previewAbortController = new AbortController();
  const signal = previewAbortController.signal;

  try {
    const sampleText = getSampleTextForLanguage(voice.primaryLang);
    const result = await synthesizeGoogleTTS({
      apiKey,
      text: sampleText,
      voiceName: voice.name,
      languageCode: voice.primaryLang,
      speed: settings.speed,
      pitch: settings.pitch,
      signal
    });

    monthlyUsage = await loadMonthlyUsage();
    renderQuotaSection();

    if (signal.aborted) return;

    previewBlobUrl = URL.createObjectURL(result.audioBlob);
    previewAudio.src = previewBlobUrl;
    previewAudio.volume = Math.max(0, Math.min(1, settings.volume));
    const ratio = Math.max(0.25, Math.min(4.0, settings.speed / (result.synthesizedRate || 1.0)));
    previewAudio.playbackRate = ratio;

    buttonEl.disabled = false;
    buttonEl.textContent = "Stop";
    await previewAudio.play();
  } catch (err) {
    if (err?.name !== "AbortError") {
      showPreviewError(err?.message || "Failed to preview voice.");
    }
    stopPreview();
  } finally {
    buttonEl.disabled = false;
    updatePreviewButtonStates();
  }
}

previewAudio.addEventListener("ended", () => {
  stopPreview();
});

previewAudio.addEventListener("error", () => {
  if (activePreviewVoice) {
    stopPreview();
  }
});

function renderVoiceList() {
  els.voiceList.textContent = "";

  if (!allVoices.length) {
    els.voiceCountLabel.textContent = "0 voices shown";
    const empty = document.createElement("div");
    empty.className = "empty-voices";
    empty.textContent =
      "Enter your Google Cloud API key above and click 'Test Key & Load Voices' to browse all available Google Cloud voices.";
    els.voiceList.appendChild(empty);
    return;
  }

  const query = els.voiceSearch.value.trim().toLowerCase();
  const langFilter = els.languageFilter.value;
  const tierFilter = els.tierFilter.value;
  const genderFilter = els.genderFilter.value;
  const favOnly = els.favoritesOnlyFilter.checked;
  const favSet = new Set(settings.favorites || []);

  const filtered = allVoices.filter((v) => {
    if (favOnly && !favSet.has(v.name)) return false;
    if (langFilter !== "ALL" && v.primaryLang !== langFilter) return false;
    if (tierFilter !== "ALL" && v.tier !== tierFilter) return false;
    if (genderFilter !== "ALL" && v.ssmlGender !== genderFilter) return false;

    if (query) {
      const haystack =
        `${v.name} ${v.primaryLang} ${v.languageLabel} ${v.tier} ${v.subLabel} ${v.ssmlGender}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    const favDiff = Number(favSet.has(b.name)) - Number(favSet.has(a.name));
    if (favDiff !== 0) return favDiff;
    const tierDiff = VOICE_TIERS.indexOf(a.tier) - VOICE_TIERS.indexOf(b.tier);
    if (tierDiff !== 0) return tierDiff;
    return a.name.localeCompare(b.name);
  });

  els.voiceCountLabel.textContent = `${filtered.length} of ${allVoices.length} voices shown`;

  if (filtered.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-voices";
    empty.textContent = "No voices match your current search or filters.";
    els.voiceList.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();

  for (const voice of filtered) {
    const isFav = favSet.has(voice.name);
    const isSelected = settings.voiceName === voice.name;

    const row = document.createElement("div");
    row.className = `voice-row${isSelected ? " selected" : ""}`;

    const left = document.createElement("div");
    left.className = "voice-left";

    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = `star-btn${isFav ? " starred" : ""}`;
    starBtn.textContent = isFav ? "\u2605" : "\u2606";
    starBtn.title = isFav ? "Remove from Favorites" : "Add to Favorites";
    starBtn.setAttribute("aria-label", starBtn.title);
    starBtn.addEventListener("click", async () => {
      const nextFavs = new Set(settings.favorites || []);
      if (nextFavs.has(voice.name)) {
        nextFavs.delete(voice.name);
      } else {
        nextFavs.add(voice.name);
      }
      settings = await saveSettings({ favorites: Array.from(nextFavs) });
      await notifyBackgroundReload();
      renderVoiceList();
      showToast(nextFavs.has(voice.name) ? "Added to Favorites" : "Removed from Favorites");
    });

    const info = document.createElement("div");
    info.className = "voice-info";

    const nameRow = document.createElement("div");
    nameRow.className = "voice-name-row";

    const nameSpan = document.createElement("span");
    nameSpan.className = "voice-name";
    nameSpan.textContent = voice.name;

    const tierBadge = document.createElement("span");
    tierBadge.className = `badge ${tierClassName(voice.tier)}`;
    tierBadge.textContent = voice.subLabel;

    const genderBadge = document.createElement("span");
    genderBadge.className = "badge badge-gender";
    genderBadge.textContent =
      voice.ssmlGender === "FEMALE"
        ? "Female"
        : voice.ssmlGender === "MALE"
          ? "Male"
          : "Neutral";

    nameRow.appendChild(nameSpan);
    nameRow.appendChild(tierBadge);
    nameRow.appendChild(genderBadge);

    if (!voice.supportsPitch) {
      const noteBadge = document.createElement("span");
      noteBadge.className = "badge badge-note";
      noteBadge.textContent = "No pitch";
      noteBadge.title = "Google Cloud TTS does not support pitch for this voice tier.";
      nameRow.appendChild(noteBadge);
    }

    const sub = document.createElement("div");
    sub.className = "voice-sub";
    sub.textContent = `${voice.languageLabel} (${voice.languageCodes.join(", ")}) \u00B7 ${(voice.naturalSampleRateHertz / 1000).toFixed(0)} kHz`;

    info.appendChild(nameRow);
    info.appendChild(sub);

    left.appendChild(starBtn);
    left.appendChild(info);

    const actions = document.createElement("div");
    actions.className = "voice-actions";

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "btn btn-secondary btn-sm preview-btn";
    previewBtn.dataset.voice = voice.name;
    previewBtn.textContent = activePreviewVoice === voice.name ? "Stop" : "Preview";
    previewBtn.addEventListener("click", () => handlePreviewVoice(voice, previewBtn));

    const selectBtn = document.createElement("button");
    selectBtn.type = "button";
    selectBtn.className = `btn btn-sm ${isSelected ? "btn-primary" : "btn-secondary"}`;
    selectBtn.textContent = isSelected ? "Selected" : "Select";
    selectBtn.disabled = isSelected;
    selectBtn.addEventListener("click", async () => {
      settings = await saveSettings({ voiceName: voice.name });
      await notifyBackgroundReload();
      updateActiveVoiceSummary();
      renderVoiceList();
      showToast(`Voice set to ${voice.name}`);
    });

    actions.appendChild(previewBtn);
    actions.appendChild(selectBtn);

    row.appendChild(left);
    row.appendChild(actions);
    frag.appendChild(row);
  }

  els.voiceList.appendChild(frag);
}

async function testKeyAndLoadVoices() {
  stopPreview();
  hidePreviewError();

  const apiKey = els.apiKeyInput.value.trim();
  if (!apiKey) {
    showApiStatus("Please enter your Google Cloud API key first.", "error");
    return;
  }

  els.testKeyBtn.disabled = true;
  els.refreshVoicesBtn.disabled = true;
  els.testKeyBtn.textContent = "Loading voices\u2026";

  try {
    const voices = await fetchGoogleVoices(apiKey);
    const cache = await saveVoicesCache(voices);
    allVoices = cache.voices;
    voicesUpdatedAt = cache.updatedAt;

    const patch = { apiKey };
    if (!settings.voiceName || !allVoices.some((v) => v.name === settings.voiceName)) {
      patch.voiceName = pickDefaultVoice(allVoices);
    }

    settings = await saveSettings(patch);
    await notifyBackgroundReload();

    populateLanguageFilter();
    updateVoicesMeta();
    updateActiveVoiceSummary();
    renderVoiceList();

    const tierCounts = VOICE_TIERS
      .map((tier) => {
        const count = allVoices.filter((v) => v.tier === tier).length;
        return count > 0 ? `${tier}: ${count}` : null;
      })
      .filter(Boolean)
      .join(" \u00B7 ");

    showApiStatus(
      `API key verified! Loaded ${allVoices.length} Google Cloud voices (${tierCounts}).`,
      "ok"
    );
    showToast("Voices updated");
  } catch (err) {
    showApiStatus(err?.message || "Failed to verify API key.", "error");
  } finally {
    els.testKeyBtn.disabled = false;
    els.refreshVoicesBtn.disabled = false;
    els.testKeyBtn.textContent = "Test Key & Load Voices";
  }
}

els.toggleKeyBtn.addEventListener("click", () => {
  const isMasked = els.apiKeyInput.type === "password";
  els.apiKeyInput.type = isMasked ? "text" : "password";
  els.toggleKeyBtn.textContent = isMasked ? "Hide" : "Show";
});

els.testKeyBtn.addEventListener("click", testKeyAndLoadVoices);
els.refreshVoicesBtn.addEventListener("click", testKeyAndLoadVoices);

els.apiKeyInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    testKeyAndLoadVoices();
  }
});

els.hardStopCheckbox.addEventListener("change", async () => {
  quotaConfig = await saveQuotaConfig({ hardStopEnabled: els.hardStopCheckbox.checked });
  await notifyBackgroundReload();
  renderQuotaSection();
  showToast(quotaConfig.hardStopEnabled ? "Hard Stop enabled" : "Paid overages allowed");
});

els.safetyCutoffInput.addEventListener("change", async () => {
  const pct = Math.max(10, Math.min(100, Math.round(Number(els.safetyCutoffInput.value) || 95)));
  els.safetyCutoffInput.value = String(pct);
  quotaConfig = await saveQuotaConfig({ safetyCutoffPercent: pct });
  await notifyBackgroundReload();
  renderQuotaSection();
  showToast(`Safety cutoff set to ${pct}%`);
});

els.restoreDefaultLimitsBtn.addEventListener("click", async () => {
  quotaConfig = await saveQuotaConfig({
    hardStopEnabled: true,
    safetyCutoffPercent: 95,
    limits: { ...DEFAULT_QUOTA_LIMITS }
  });
  await notifyBackgroundReload();
  renderQuotaSection();
  showToast("Default free limits restored");
});

els.resetAllQuotaBtn.addEventListener("click", async () => {
  monthlyUsage = await resetMonthlyBucketUsage(null);
  await notifyBackgroundReload();
  renderQuotaSection();
  showToast("All monthly counters reset");
});

els.defaultSpeed.addEventListener("input", () => {
  const speed = Number(els.defaultSpeed.value);
  els.defaultSpeedVal.textContent = `${speed.toFixed(2)}x`;
});

els.defaultSpeed.addEventListener("change", async () => {
  const speed = Number(els.defaultSpeed.value);
  settings = await saveSettings({ speed });
  await notifyBackgroundReload();
  showToast();
});

els.defaultPitch.addEventListener("input", () => {
  const pitch = Number(els.defaultPitch.value);
  els.defaultPitchVal.textContent = formatPitch(pitch);
});

els.defaultPitch.addEventListener("change", async () => {
  const pitch = Number(els.defaultPitch.value);
  settings = await saveSettings({ pitch });
  await notifyBackgroundReload();
  showToast();
});

els.defaultVolume.addEventListener("input", () => {
  const volume = Number(els.defaultVolume.value);
  els.defaultVolumeVal.textContent = `${Math.round(volume * 100)}%`;
});

els.defaultVolume.addEventListener("change", async () => {
  const volume = Number(els.defaultVolume.value);
  settings = await saveSettings({ volume });
  await notifyBackgroundReload();
  showToast();
});

els.autoStartCheckbox.addEventListener("change", async () => {
  settings = await saveSettings({ autoStartOnPopup: els.autoStartCheckbox.checked });
  await notifyBackgroundReload();
  showToast();
});

els.voiceSearch.addEventListener("input", renderVoiceList);
els.languageFilter.addEventListener("change", renderVoiceList);
els.tierFilter.addEventListener("change", renderVoiceList);
els.genderFilter.addEventListener("change", renderVoiceList);
els.favoritesOnlyFilter.addEventListener("change", renderVoiceList);

browser.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[QUOTA_STORAGE_KEYS.USAGE] || changes[QUOTA_STORAGE_KEYS.CONFIG]) {
    [quotaConfig, monthlyUsage] = await Promise.all([
      loadQuotaConfig(),
      loadMonthlyUsage()
    ]);
    const active = document.activeElement;
    const editingQuotaInput = active && active.closest("#quotaTableBody");
    if (!editingQuotaInput) {
      renderQuotaSection();
    }
  }
});

async function init() {
  const [loadedSettings, cache, loadedQuotaConfig, loadedUsage] = await Promise.all([
    loadSettings(),
    loadVoicesCache(),
    loadQuotaConfig(),
    loadMonthlyUsage()
  ]);

  settings = loadedSettings;
  allVoices = cache.voices;
  voicesUpdatedAt = cache.updatedAt;
  quotaConfig = loadedQuotaConfig;
  monthlyUsage = loadedUsage;

  els.apiKeyInput.value = settings.apiKey || "";
  els.defaultSpeed.value = String(settings.speed);
  els.defaultSpeedVal.textContent = `${Number(settings.speed).toFixed(2)}x`;
  els.defaultPitch.value = String(settings.pitch);
  els.defaultPitchVal.textContent = formatPitch(settings.pitch);
  els.defaultVolume.value = String(settings.volume);
  els.defaultVolumeVal.textContent = `${Math.round(Number(settings.volume) * 100)}%`;
  els.autoStartCheckbox.checked = Boolean(settings.autoStartOnPopup);

  populateLanguageFilter();
  updateVoicesMeta();
  updateActiveVoiceSummary();
  renderQuotaSection();
  renderVoiceList();
}

init().catch((err) => {
  console.error("[CloudRead] Options init error:", err);
});