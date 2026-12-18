const beijingFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
})

// Audit timestamps must identify an instant; never guess the zone of local text.
export function formatAuditTime(value) {
  if (typeof value !== 'string') return '—'
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value)
  if (!match) return '—'
  const [, year, month, day, hour, minute, second, zone, offsetHour, offsetMinute] = match
  const parts = [year, month, day, hour, minute, second].map(Number)
  const [y, m, d, h, min, sec] = parts
  if (y < 1 || m < 1 || m > 12 || d < 1 || h > 23 || min > 59 || sec > 59) return '—'
  const calendar = new Date(0)
  calendar.setUTCFullYear(y, m - 1, d)
  calendar.setUTCHours(h, min, sec, 0)
  if (calendar.getUTCFullYear() !== y || calendar.getUTCMonth() !== m - 1 || calendar.getUTCDate() !== d) return '—'
  if (zone !== 'Z' && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) return '—'
  const instant = new Date(value)
  if (!Number.isFinite(instant.getTime())) return '—'
  const formatted = Object.fromEntries(beijingFormatter.formatToParts(instant).map(part => [part.type, part.value]))
  if (Number(formatted.year) > 9999) return '—'
  return `${formatted.year.padStart(4, '0')}-${formatted.month}-${formatted.day} ${formatted.hour}:${formatted.minute}:${formatted.second}`
}
