export const QUOTA_STORAGE_KEYS = {
  CONFIG: "cloudread_quota_config",
  USAGE: "cloudread_monthly_usage"
};

export const QUOTA_BUCKETS = [
  {
    id: "standard_wavenet",
    label: "Standard & WaveNet",
    shortLabel: "Standard / WaveNet",
    description: "Shared free tier across Standard and WaveNet voices",
    defaultLimit: 4_000_000
  },
  {
    id: "neural2_polyglot",
    label: "Neural2 & Polyglot",
    shortLabel: "Neural2 / Polyglot",
    description: "Shared free tier across Neural2 and Polyglot voices",
    defaultLimit: 1_000_000
  },
  {
    id: "chirp3_hd",
    label: "Chirp 3 HD",
    shortLabel: "Chirp 3 HD",
    description: "Google Cloud Chirp 3 HD voices",
    defaultLimit: 1_000_000
  },
  {
    id: "studio",
    label: "Studio",
    shortLabel: "Studio",
    description: "Google Cloud Studio voices",
    defaultLimit: 1_000_000
  },
  {
    id: "other",
    label: "Other / Paid-Only",
    shortLabel: "Other / Paid-Only",
    description: "Uncategorized or paid-only voices (News, Casual, Journey, Chirp HD, Custom)",
    defaultLimit: 0
  }
];

export const DEFAULT_QUOTA_LIMITS = Object.freeze({
  standard_wavenet: 4_000_000,
  neural2_polyglot: 1_000_000,
  chirp3_hd: 1_000_000,
  studio: 1_000_000,
  other: 0
});

export const DEFAULT_QUOTA_CONFIG = Object.freeze({
  hardStopEnabled: true,
  safetyCutoffPercent: 95,
  limits: { ...DEFAULT_QUOTA_LIMITS }
});

const textEncoder = new TextEncoder();

// Serialized promise queue to guarantee zero race conditions / leakage across
// concurrent playback + background prefetch synthesis calls.
let quotaMutex = Promise.resolve();

function withQuotaLock(task) {
  const run = quotaMutex.then(task, task);
  quotaMutex = run.catch(() => {});
  return run;
}

/**
 * Custom error thrown before fetch() when a synthesis chunk would exceed
 * the bucket's monthly safety cap.
 */
export class QuotaExceededError extends Error {
  constructor({ bucketId, bucketLabel, used, limit, effectiveCap, chunkCost }) {
    super(
      `Free tier limit reached for ${bucketLabel}. Switch to another free voice tier or adjust your cap in Settings.`
    );
    this.name = "QuotaExceededError";
    this.bucketId = bucketId;
    this.bucketLabel = bucketLabel;
    this.used = used;
    this.limit = limit;
    this.effectiveCap = effectiveCap;
    this.chunkCost = chunkCost;
  }
}

/**
 * Return current calendar month key in UTC ("YYYY-MM").
 */
export function getCurrentUtcMonth(date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * Map a Google Cloud voice name to its shared Google Cloud SKU billing bucket.
 */
export function getQuotaBucketId(voiceName = "") {
  const lower = (voiceName || "").toLowerCase();
  if (!lower) return "other";
  if (lower.includes("chirp3-hd") || lower.includes("chirp3")) {
    return "chirp3_hd";
  }
  if (lower.includes("-studio-")) {
    return "studio";
  }
  if (lower.includes("-neural2-") || lower.includes("-polyglot-")) {
    return "neural2_polyglot";
  }
  if (lower.includes("-standard-") || lower.includes("-wavenet-")) {
    return "standard_wavenet";
  }
  return "other";
}

export function getBucketMeta(bucketId) {
  return (
    QUOTA_BUCKETS.find((b) => b.id === bucketId) ||
    QUOTA_BUCKETS[QUOTA_BUCKETS.length - 1]
  );
}

/**
 * Conservative character/byte billing cost:
 * Math.max(text.length, UTF-8 byte length) so multi-byte characters never undercount.
 */
export function calculateConservativeCost(text = "") {
  const clean = (text || "").trim();
  if (!clean) return 0;
  return Math.max(clean.length, textEncoder.encode(clean).length);
}

function createEmptyUsageRecord(month) {
  return {
    month,
    buckets: {
      standard_wavenet: 0,
      neural2_polyglot: 0,
      chirp3_hd: 0,
      studio: 0,
      other: 0
    },
    warned80: {
      standard_wavenet: false,
      neural2_polyglot: false,
      chirp3_hd: false,
      studio: false,
      other: false
    },
    updatedAt: Date.now()
  };
}

export async function loadQuotaConfig() {
  const data = await browser.storage.local.get(QUOTA_STORAGE_KEYS.CONFIG);
  const raw = data[QUOTA_STORAGE_KEYS.CONFIG] || {};
  const cutoff = Number(raw.safetyCutoffPercent);
  const safetyCutoffPercent = Number.isFinite(cutoff)
    ? Math.max(10, Math.min(100, Math.round(cutoff)))
    : DEFAULT_QUOTA_CONFIG.safetyCutoffPercent;

  const mergedLimits = { ...DEFAULT_QUOTA_LIMITS };
  if (raw.limits && typeof raw.limits === "object") {
    for (const bucket of QUOTA_BUCKETS) {
      const val = Number(raw.limits[bucket.id]);
      if (Number.isFinite(val) && val >= 0) {
        mergedLimits[bucket.id] = Math.floor(val);
      }
    }
  }

  return {
    hardStopEnabled:
      typeof raw.hardStopEnabled === "boolean"
        ? raw.hardStopEnabled
        : DEFAULT_QUOTA_CONFIG.hardStopEnabled,
    safetyCutoffPercent,
    limits: mergedLimits
  };
}

export async function saveQuotaConfig(partial) {
  const current = await loadQuotaConfig();
  const nextLimits = {
    ...current.limits,
    ...(partial.limits || {})
  };
  for (const bucket of QUOTA_BUCKETS) {
    const val = Number(nextLimits[bucket.id]);
    nextLimits[bucket.id] = Number.isFinite(val) && val >= 0
      ? Math.floor(val)
      : DEFAULT_QUOTA_LIMITS[bucket.id];
  }

  const rawCutoff =
    partial.safetyCutoffPercent !== undefined
      ? Number(partial.safetyCutoffPercent)
      : current.safetyCutoffPercent;

  const next = {
    hardStopEnabled:
      typeof partial.hardStopEnabled === "boolean"
        ? partial.hardStopEnabled
        : current.hardStopEnabled,
    safetyCutoffPercent: Number.isFinite(rawCutoff)
      ? Math.max(10, Math.min(100, Math.round(rawCutoff)))
      : current.safetyCutoffPercent,
    limits: nextLimits
  };

  await browser.storage.local.set({ [QUOTA_STORAGE_KEYS.CONFIG]: next });
  return next;
}

export async function loadMonthlyUsage() {
  const currentMonth = getCurrentUtcMonth();
  const data = await browser.storage.local.get(QUOTA_STORAGE_KEYS.USAGE);
  const raw = data[QUOTA_STORAGE_KEYS.USAGE];

  if (!raw || raw.month !== currentMonth) {
    const fresh = createEmptyUsageRecord(currentMonth);
    await browser.storage.local.set({ [QUOTA_STORAGE_KEYS.USAGE]: fresh });
    return fresh;
  }

  const buckets = { ...createEmptyUsageRecord(currentMonth).buckets };
  const warned80 = { ...createEmptyUsageRecord(currentMonth).warned80 };

  for (const b of QUOTA_BUCKETS) {
    const val = Number(raw.buckets?.[b.id]);
    buckets[b.id] = Number.isFinite(val) && val >= 0 ? Math.floor(val) : 0;
    warned80[b.id] = Boolean(raw.warned80?.[b.id]);
  }

  return {
    month: currentMonth,
    buckets,
    warned80,
    updatedAt: raw.updatedAt || Date.now()
  };
}

export function getEffectiveBucketCap(bucketId, quotaConfig) {
  const limit = Number(quotaConfig?.limits?.[bucketId] ?? DEFAULT_QUOTA_LIMITS[bucketId] ?? 0);
  const cutoffPct = Number(quotaConfig?.safetyCutoffPercent ?? 95);
  if (limit <= 0) return 0;
  return Math.floor(limit * (cutoffPct / 100));
}

export function getBucketUsageSummary(bucketId, usage, quotaConfig) {
  const meta = getBucketMeta(bucketId);
  const used = Number(usage?.buckets?.[bucketId] || 0);
  const limit = Number(quotaConfig?.limits?.[bucketId] ?? meta.defaultLimit);
  const effectiveCap = getEffectiveBucketCap(bucketId, quotaConfig);
  const hardStopEnabled = Boolean(quotaConfig?.hardStopEnabled ?? true);

  let percentOfCap = 0;
  if (effectiveCap > 0) {
    percentOfCap = (used / effectiveCap) * 100;
  } else if (used > 0 || hardStopEnabled) {
    percentOfCap = 100;
  }

  const remainingCap = Math.max(0, effectiveCap - used);
  const remainingFree = Math.max(0, limit - used);

  return {
    bucketId: meta.id,
    label: meta.label,
    shortLabel: meta.shortLabel,
    description: meta.description,
    used,
    limit,
    effectiveCap,
    hardStopEnabled,
    percentOfCap,
    remainingCap,
    remainingFree,
    isBlocked: hardStopEnabled && (effectiveCap === 0 || used >= effectiveCap),
    isWarning: effectiveCap > 0 && percentOfCap >= 80 && percentOfCap < 100
  };
}

async function fireDesktopNotification({ id, title, message, highPriority = false }) {
  if (!browser.notifications?.create) return;
  try {
    const iconUrl = browser.runtime.getURL("icons/icon.svg");
    await browser.notifications.create(id, {
      type: "basic",
      iconUrl,
      title,
      message,
      priority: highPriority ? 2 : 1
    });
  } catch (err) {
    console.warn("[CloudRead] Notification failed:", err);
  }
}

export async function reserveQuotaBeforeSynthesis({ voiceName, text }) {
  const chunkCost = calculateConservativeCost(text);
  const bucketId = getQuotaBucketId(voiceName);
  const meta = getBucketMeta(bucketId);

  return withQuotaLock(async () => {
    const [quotaConfig, usage] = await Promise.all([
      loadQuotaConfig(),
      loadMonthlyUsage()
    ]);

    const currentUsed = usage.buckets[bucketId] || 0;
    const limit = quotaConfig.limits[bucketId] ?? meta.defaultLimit;
    const effectiveCap = getEffectiveBucketCap(bucketId, quotaConfig);

    if (quotaConfig.hardStopEnabled && currentUsed + chunkCost > effectiveCap) {
      const error = new QuotaExceededError({
        bucketId,
        bucketLabel: meta.label,
        used: currentUsed,
        limit,
        effectiveCap,
        chunkCost
      });

      await fireDesktopNotification({
        id: `cloudread-quota-stop-${usage.month}-${bucketId}-${Date.now()}`,
        title: `CloudRead: Free Tier Limit Reached (${meta.label})`,
        message: error.message,
        highPriority: true
      });

      throw error;
    }

    const newUsed = currentUsed + chunkCost;
    usage.buckets[bucketId] = newUsed;
    usage.updatedAt = Date.now();

    let shouldWarn80 = false;
    if (effectiveCap > 0 && !usage.warned80[bucketId]) {
      const threshold80 = Math.floor(effectiveCap * 0.8);
      if (newUsed >= threshold80) {
        usage.warned80[bucketId] = true;
        shouldWarn80 = true;
      }
    }

    await browser.storage.local.set({ [QUOTA_STORAGE_KEYS.USAGE]: usage });

    if (shouldWarn80) {
      const remainingCap = Math.max(0, effectiveCap - newUsed);
      const remainingFree = Math.max(0, limit - newUsed);
      const pct = Math.min(100, Math.round((newUsed / effectiveCap) * 100));

      await fireDesktopNotification({
        id: `cloudread-quota-warn80-${usage.month}-${bucketId}`,
        title: `CloudRead: 80% Quota Warning (${meta.label})`,
        message: `${pct}% of your ${meta.label} monthly safety cap used. ${remainingCap.toLocaleString()} chars remain before Hard Stop (${remainingFree.toLocaleString()} free tier chars remaining this month).`,
        highPriority: false
      });
    }

    return {
      bucketId,
      chunkCost,
      newUsed,
      effectiveCap,
      limit,
      month: usage.month
    };
  });
}

export async function refundQuotaReservation({ bucketId, chunkCost, month }) {
  if (!bucketId || !chunkCost || chunkCost <= 0) return;

  return withQuotaLock(async () => {
    const usage = await loadMonthlyUsage();
    if (usage.month !== month) return;

    usage.buckets[bucketId] = Math.max(0, (usage.buckets[bucketId] || 0) - chunkCost);
    usage.updatedAt = Date.now();
    await browser.storage.local.set({ [QUOTA_STORAGE_KEYS.USAGE]: usage });
  });
}

export async function setManualBucketUsage(bucketId, exactCount) {
  const sanitized = Math.max(0, Math.floor(Number(exactCount) || 0));

  return withQuotaLock(async () => {
    const [quotaConfig, usage] = await Promise.all([
      loadQuotaConfig(),
      loadMonthlyUsage()
    ]);

    usage.buckets[bucketId] = sanitized;
    const effectiveCap = getEffectiveBucketCap(bucketId, quotaConfig);
    if (effectiveCap > 0 && sanitized < Math.floor(effectiveCap * 0.8)) {
      usage.warned80[bucketId] = false;
    }
    usage.updatedAt = Date.now();

    await browser.storage.local.set({ [QUOTA_STORAGE_KEYS.USAGE]: usage });
    return usage;
  });
}

export async function resetMonthlyBucketUsage(bucketId = null) {
  return withQuotaLock(async () => {
    const usage = await loadMonthlyUsage();

    if (bucketId) {
      usage.buckets[bucketId] = 0;
      usage.warned80[bucketId] = false;
    } else {
      for (const b of QUOTA_BUCKETS) {
        usage.buckets[b.id] = 0;
        usage.warned80[b.id] = false;
      }
    }

    usage.updatedAt = Date.now();
    await browser.storage.local.set({ [QUOTA_STORAGE_KEYS.USAGE]: usage });
    return usage;
  });
}