const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
export const DEFAULT_EMOTION_KEYWORDS = Object.freeze({
  distress: Object.freeze([
    "难过",
    "崩溃",
    "焦虑",
    "压力",
    "挫败",
    "好烦",
    "烦死",
    "累死",
    "不想活",
    "失望",
  ]),
  positive: Object.freeze([
    "开心",
    "太棒",
    "成功了",
    "好喜欢",
    "谢谢你",
    "松了一口气",
    "释然",
  ]),
  highIntensity: Object.freeze(["崩溃", "烦死", "累死", "不想活"]),
});
export const DEFAULT_COMPANION_SETTINGS = Object.freeze({
  analysisEnabled: false,
  proactiveContactEnabled: false,
  cooldownMs: 60 * 60 * 1000,
  dailyLimit: 3,
  observationTtlMs: 24 * 60 * 60 * 1000,
  quietHours: null,
  michoSourceIds: Object.freeze([]),
  keywordRules: DEFAULT_EMOTION_KEYWORDS,
});

export function keywordRulesValid(value) {
  return (
    object(value) &&
    Object.keys(value).length === 3 &&
    ["distress", "positive", "highIntensity"].every(
      (category) =>
        Array.isArray(value[category]) &&
        value[category].length <= 100 &&
        value[category].every(
          (term) =>
            typeof term === "string" &&
            term.trim().length > 0 &&
            [...term.trim()].length <= 64,
        ),
    )
  );
}

const duration = (value, minimum, maximum) =>
  Number.isFinite(value) && value >= minimum && value <= maximum;
const quietHoursValid = (value) =>
  value === null ||
  (object(value) &&
    Object.keys(value).length === 2 &&
    ["start", "end"].every(
      (key) =>
        typeof value[key] === "string" &&
        /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value[key]),
    ));
const fields = {
  analysisEnabled: (value) => typeof value === "boolean",
  proactiveContactEnabled: (value) => typeof value === "boolean",
  cooldownMs: (value) => duration(value, 0, 7 * 24 * 60 * 60 * 1000),
  dailyLimit: (value) => Number.isInteger(value) && duration(value, 0, 100),
  observationTtlMs: (value) => duration(value, 1, 30 * 24 * 60 * 60 * 1000),
  quietHours: quietHoursValid,
  michoSourceIds: (value) =>
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 512,
    ),
  keywordRules: keywordRulesValid,
};

export function companionSettingsValid(
  value,
  { partial = false, allowUnknown = true } = {},
) {
  if (
    !object(value) ||
    (!allowUnknown &&
      Object.keys(value).some((key) => !Object.hasOwn(fields, key)))
  )
    return false;
  return Object.entries(fields).every(([key, valid]) =>
    Object.hasOwn(value, key)
      ? valid(value[key])
      : partial || key === "keywordRules",
  );
}

export function normalizeKeywordRules(value) {
  return Object.fromEntries(
    Object.entries(DEFAULT_EMOTION_KEYWORDS).map(([category, defaults]) => {
      const terms = value?.[category] ?? defaults;
      const seen = new Set();
      return [
        category,
        terms
          .map((term) => term.trim())
          .filter((term) => {
            const key = term.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }),
      ];
    }),
  );
}

export function normalizeCompanionSettings(value) {
  const settings = { ...DEFAULT_COMPANION_SETTINGS, ...(value ?? {}) };
  return {
    analysisEnabled: settings.analysisEnabled === true,
    proactiveContactEnabled: settings.proactiveContactEnabled === true,
    cooldownMs: fields.cooldownMs(settings.cooldownMs)
      ? settings.cooldownMs
      : DEFAULT_COMPANION_SETTINGS.cooldownMs,
    dailyLimit: fields.dailyLimit(settings.dailyLimit)
      ? settings.dailyLimit
      : DEFAULT_COMPANION_SETTINGS.dailyLimit,
    observationTtlMs: fields.observationTtlMs(settings.observationTtlMs)
      ? settings.observationTtlMs
      : DEFAULT_COMPANION_SETTINGS.observationTtlMs,
    quietHours: quietHoursValid(settings.quietHours)
      ? settings.quietHours
      : null,
    michoSourceIds: fields.michoSourceIds(settings.michoSourceIds)
      ? [...settings.michoSourceIds]
      : [],
    keywordRules: normalizeKeywordRules(
      keywordRulesValid(settings.keywordRules)
        ? settings.keywordRules
        : DEFAULT_EMOTION_KEYWORDS,
    ),
  };
}
