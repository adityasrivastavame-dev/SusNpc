const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});
const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function imperiaTime(date = new Date()) {
  const parts = Object.fromEntries(clock.formatToParts(date).map(p => [p.type, p.value]));
  return { day: days.indexOf(parts.weekday), mins: Number(parts.hour)*60 + Number(parts.minute),
    text: parts.hour + ":" + parts.minute };
}

// Service in the bundled feed repeats weekly. A missing day means no service.
export function departures(timings, stopIds, line, limit = 3, now = imperiaTime()) {
  const ids = Array.isArray(stopIds) ? stopIds : [stopIds];
  const result = [];
  for (let offset = 0; offset <= 7; offset++) {
    const day = (now.day + offset) % 7;
    const key = day === 0 ? "sun" : day === 6 ? "sat" : "wd";
    const times = new Set(ids.flatMap(id => timings?.[id]?.[line]?.[key] || []));
    for (const time of [...times].sort()) {
      const [hour, minute] = time.split(":").map(Number);
      const diffMins = offset * 1440 + hour * 60 + minute - now.mins;
      if (diffMins < 0) continue;
      const dayLabel = offset === 0 ? "" : offset === 1 ? "Tomorrow" : days[day];
      result.push({ time, diffMins, dayLabel });
      if (result.length >= limit) return result;
    }
  }
  return result;
}
