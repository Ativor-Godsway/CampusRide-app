/**
 * What a time field gave us, as "HH:MM" (24-hour, Ghana time), or null.
 *
 * <input type="time"> shows 12-hour times (8:30 AM) in Safari and Chrome on
 * a 12-hour Mac, but its value should be "08:30". It isn't always: with
 * seconds it is "08:30:00", while a time is half typed it is "", and where a
 * browser shows a plain text box instead the admin types "8:30 AM" or
 * "7 pm". All of these are read here, the same way, before saving.
 */
export function timeInputValue(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\./g, "");
  if (!v) return null;
  const h24 = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\d+)?)?$/.exec(v);
  if (h24) {
    const h = Number(h24[1]);
    const m = Number(h24[2]);
    return h <= 23 && m <= 59 ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` : null;
  }
  const h12 = /^(\d{1,2})(?::(\d{2}))? ?([ap])m?$/.exec(v);
  if (h12) {
    const h = Number(h12[1]);
    const m = Number(h12[2] ?? "0");
    if (h < 1 || h > 12 || m > 59) return null;
    const hour = (h % 12) + (h12[3] === "p" ? 12 : 0);
    return `${String(hour).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
  return null;
}
