/** Calendar hints are context, never permission or a reason to contact by themselves. */
export function buildTemporalContext(now, settings = {}) {
  const timeZone = settings.timeZone ?? "UTC";
  const date = new Date(now);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  );
  const monthDay = `${parts.month}-${parts.day}`;
  const calendarHints = [];
  const fixed = { "01-01": "new_year", "12-25": "christmas" };
  if (fixed[monthDay]) calendarHints.push(fixed[monthDay]);
  const lunar = Object.fromEntries(
    new Intl.DateTimeFormat("en-u-ca-chinese", {
      timeZone,
      month: "numeric",
      day: "numeric",
    })
      .formatToParts(date)
      .map(({ type, value }) => [type, value]),
  );
  if (lunar.month === "1" && lunar.day === "1")
    calendarHints.push("lunar_new_year");
  if (lunar.month === "8" && lunar.day === "15")
    calendarHints.push("mid_autumn");
  return {
    now: date.toISOString(),
    timeZone,
    localDate: `${parts.year}-${monthDay}`,
    localTime: `${parts.hour}:${parts.minute}`,
    isWeekend: ["Sat", "Sun"].includes(parts.weekday),
    calendarHints,
    importantDates: (settings.importantDates ?? []).filter(
      (entry) => entry.monthDay === monthDay,
    ),
  };
}

export function localDay(now, timeZone = "UTC") {
  return buildTemporalContext(now, { timeZone }).localDate;
}
