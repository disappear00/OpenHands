export const MICHO_RELATIONSHIP_DIMENSIONS = Object.freeze([
  "familiarity",
  "communicationQuality",
  "trust",
  "personaFit",
  "proactiveReceptivity",
  "continuity",
]);
export const michoBindingKey = (binding) =>
  binding
    ? JSON.stringify([
        binding.backendId,
        binding.profileId,
        ...(binding.conversationId ? [binding.conversationId] : []),
      ])
    : null;
const round = (value) => Math.round(value * 1000) / 1000;
const clamp = (value) => Math.max(0, Math.min(100, value));
export const MICHO_INITIAL_CLOSENESS = 60;
export const MICHO_MAX_COOLDOWN_MS = 30 * 60000;
export const MICHO_REVIEW_RECOVERY_MS = 10 * 60000;
export const MICHO_SPACE_COOLDOWN_MS = 15 * 60000;
const MAX_COOLDOWN_COMMAND_TEXT = 6000;

/** A narrow user setting command, not an emotion/contact keyword classifier. */
export function parseMichoCooldownRequest(text) {
  text = text.slice(0, MAX_COOLDOWN_COMMAND_TEXT);
  const pattern =
    /(?:^|[\n。！？!?；;])\s*(?:(?:请\s*)?(?:把|将)?\s*冷却(?:时间|时长)?\s*(?:改成|改为|设成|设为|设置为|调整为|调整到|缩短到|延长到)|(?:please\s+)?(?:set|change|shorten|extend)\s+(?:the\s+)?(?:proactive\s+)?cooldown\s+(?:to|for))\s*(?<amount>\d+(?:\.\d+)?|半|[零〇一二两三四五六七八九十]+|zero|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|half)\s*(?<unit>分钟?|秒钟?|小时|minutes?|mins?|seconds?|secs?|hours?)(?![\dA-Za-z半零〇一二两三四五六七八九十百])/giu;
  const digits = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  const words = {
    zero: 0,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    twenty: 20,
    thirty: 30,
    half: 0.5,
    半: 0.5,
  };
  let result = null;
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(0, match.index);
    const line = before.slice(before.lastIndexOf("\n") + 1);
    if (
      line.trimStart().startsWith(">") ||
      (before.match(/(?<!\\)`/gu)?.length ?? 0) % 2
    )
      continue;
    const quotes = [],
      pairs = { "“": "”", "‘": "’", "「": "」", "『": "』" };
    for (let i = 0; i < before.length; i++) {
      const char = before[i];
      if (before[i - 1] === "\\") continue;
      if (
        char === "'" &&
        /\p{L}/u.test(before[i - 1] ?? "") &&
        /\p{L}/u.test(before[i + 1] ?? "")
      )
        continue;
      if (char === quotes.at(-1)) quotes.pop();
      else if (pairs[char]) quotes.push(pairs[char]);
      else if (char === '"' || char === "'") quotes.push(char);
    }
    if (quotes.length) continue;
    const raw = match.groups.amount.toLowerCase(),
      unit = match.groups.unit.toLowerCase();
    const parts = raw.split("十");
    const amount = /^[\d.]+$/u.test(raw)
      ? Number(raw)
      : (words[raw] ??
        (parts.length === 2
          ? (parts[0] ? digits[parts[0]] : 1) * 10 +
            (parts[1] ? digits[parts[1]] : 0)
          : digits[raw]));
    if (!Number.isFinite(amount)) continue;
    const minutes = Math.min(
      30,
      /^(?:小时|hour)/u.test(unit)
        ? amount * 60
        : /^(?:秒|sec)/u.test(unit)
          ? amount / 60
          : amount,
    );
    result = {
      minutes,
      evidence: match[0].replace(/^[\n。！？!?；;]\s*/u, "").trim(),
    };
  }
  return result;
}

/** A missing model timestamp delays a review; it never cancels enabled care. */
export function michoNextReviewAt({
  suggested,
  now,
  previous,
  space = false,
  shorten = false,
}) {
  const proposed = Date.parse(suggested);
  const prior = Date.parse(previous);
  return new Date(
    Math.min(
      now + MICHO_MAX_COOLDOWN_MS,
      Math.max(
        Number.isFinite(proposed) && proposed > now
          ? proposed
          : now + (space ? MICHO_SPACE_COOLDOWN_MS : MICHO_REVIEW_RECOVERY_MS),
        now + 1,
        !shorten &&
          !Number.isFinite(proposed) &&
          Number.isFinite(prior) &&
          prior > now
          ? prior
          : 0,
      ),
    ),
  ).toISOString();
}

export function initialMichoPersonality(
  binding,
  baselineDimensions = Object.fromEntries(
    MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, MICHO_INITIAL_CLOSENESS]),
  ),
) {
  return {
    bindingKey: michoBindingKey(binding),
    revision: 0,
    closeness: round(
      MICHO_RELATIONSHIP_DIMENSIONS.reduce(
        (sum, key) => sum + baselineDimensions[key],
        0,
      ) / MICHO_RELATIONSHIP_DIMENSIONS.length,
    ),
    dimensions: structuredClone(baselineDimensions),
    baselineDimensions: structuredClone(baselineDimensions),
    lastDirectInteractionAt: null,
    nextEligibleAt: null,
    activePlan: null,
    pendingAction: null,
    contactPaused: false,
    careStartedAt: null,
    updatedAt: null,
  };
}

/** Only the store calls this reducer. Applied changes remain auditable and bounded. */
export function applyMichoDecision(state, event, recent = []) {
  const next = structuredClone(state);
  const current = Date.parse(event.createdAt);
  const changes = Object.fromEntries(
    MICHO_RELATIONSHIP_DIMENSIONS.map((key) => [key, 0]),
  );
  if (event.kind === "relationship" && event.status !== "retracted") {
    const proposed = event.relationshipChange;
    const positive = (window) =>
      Array.isArray(recent)
        ? recent
            .filter(
              (item) =>
                item.kind === "relationship" &&
                item.status !== "retracted" &&
                current - Date.parse(item.createdAt) >= 0 &&
                current - Date.parse(item.createdAt) < window,
            )
            .reduce(
              (sum, item) => sum + Math.max(0, item.closenessChange ?? 0),
              0,
            )
        : window === 3600000
          ? recent.hour
          : recent.day;
    const growth = Math.max(
      0,
      Math.min(1 - positive(3600000), 5 - positive(86400000)),
    );
    const maximum = Math.max(
      0,
      ...MICHO_RELATIONSHIP_DIMENSIONS.map((key) => proposed?.[key] ?? 0),
    );
    const scale = maximum > 0 ? Math.min(1, growth / maximum) : 1;
    for (const key of MICHO_RELATIONSHIP_DIMENSIONS) {
      const delta = proposed?.[key] ?? 0;
      changes[key] = round(
        clamp(
          next.dimensions[key] +
            (delta > 0 ? delta * scale : Math.max(-2, delta)),
        ) - next.dimensions[key],
      );
      next.dimensions[key] = round(next.dimensions[key] + changes[key]);
    }
    next.lastDirectInteractionAt = event.createdAt;
  }
  next.closeness = round(
    MICHO_RELATIONSHIP_DIMENSIONS.reduce(
      (sum, key) => sum + next.dimensions[key],
      0,
    ) / MICHO_RELATIONSHIP_DIMENSIONS.length,
  );
  if (event.kind === "care" && event.status === "generated")
    next.careStartedAt ??= event.createdAt;
  if (event.planningVersion >= 2) next.contactPaused = false;
  else {
    if (event.contactPreference === "space") next.contactPaused = true;
    if (event.kind === "relationship" && event.contactPreference === "welcome")
      next.contactPaused = false;
  }
  next.nextEligibleAt = event.nextEligibleAt ?? null;
  next.activePlan =
    event.scheduleCare && event.nextEligibleAt && !next.contactPaused
      ? {
          id: event.id,
          dueAt: event.nextEligibleAt,
          userRef: event.userRef,
          answerRef: event.answerRef,
        }
      : null;
  next.updatedAt = event.createdAt;
  next.revision++;
  return {
    state: next,
    dimensionChanges: changes,
    closenessChange: round(next.closeness - state.closeness),
  };
}
