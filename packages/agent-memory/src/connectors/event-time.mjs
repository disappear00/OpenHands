const formatters = new Map();
const aware = (value) =>
  typeof value === "string" &&
  /(Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value));

export function validEventTimeZone(zone) {
  if (typeof zone !== "string" || !zone || zone.length > 128) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function wallClock(instant, zone) {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (formatters.size >= 16) formatters.clear();
    formatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(
    formatter
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${String(new Date(instant).getUTCMilliseconds()).padStart(3, "0")}`;
}

/** Unknown/ambiguous wall clocks stay unknown unless the source timezone is explicit. */
export function parseEventTimestamp(value, zone) {
  if (aware(value)) return new Date(value).toISOString();
  if (
    !validEventTimeZone(zone) ||
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value)
  )
    return null;
  // Z is used only for wall-clock arithmetic; it is never assigned to the source.
  const wall = Date.parse(`${value}Z`);
  if (!Number.isFinite(wall)) return null;
  const canonical = new Date(wall).toISOString().slice(0, -1);
  const supplied = value.includes(".")
    ? `${value.split(".")[0]}.${value.split(".")[1].padEnd(3, "0").slice(0, 3)}`
    : `${value}.000`;
  if (canonical !== supplied) return null;
  const candidates = new Set();
  // Both sides of a DST transition must agree; gaps and folds cannot prove freshness.
  for (const delta of [-48, 0, 48]) {
    const sample = wall + delta * 3600000;
    const offset = Date.parse(`${wallClock(sample, zone)}Z`) - sample;
    const candidate = wall - offset;
    if (wallClock(candidate, zone) === canonical) candidates.add(candidate);
  }
  return candidates.size === 1
    ? new Date([...candidates][0]).toISOString()
    : null;
}

/** Query a naive-clock source in its own clock, while persisting UTC watermarks. */
export function formatEventQueryTimestamp(value, zone) {
  return validEventTimeZone(zone) && aware(value)
    ? wallClock(Date.parse(value), zone)
    : value;
}
