// Reading the plain text the Claude CLI prints for /usage and when a usage limit is hit. Both reach the chat as a
// `<synthetic>` notice (checked against real chats), in English, with fields separated by a middle dot. Pure: no
// DOM, no clock (the caller passes the instant a relative reset time is resolved from).

const SEP = /\s+[·•|]\s+/
const LIMIT_LINE = /^(.+?):\s*(\d+(?:\.\d+)?)%\s+used(?:\s+[·•|]\s+resets\s+(.+?))?\s*$/i
const PERIOD_LINE = /^(Last\s+\S+)\s+[·•|]\s+(.+)$/i
const TIP_LINE = /^\s+(\d+(?:\.\d+)?)%\s+(.+)$/
const TOP_LINE = /^\s+(Top\s[^:]+):\s+(.+)$/i
const BREAKDOWN_LINE = /^breakdown\s+[·•|]\s+(.+)$/i
const CONTRIBUTING_LINE = /^what's contributing/i
const LIMIT_NOTICE = /hit your\s+(.+?)\s+limit\s+[·•|-]\s+resets\s+(.+?)\s*$/i
const TIME_ZONE_SUFFIX = /^(.*?)\s*\(([^)]+)\)$/
const RESET_TIME = /^(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// "Dec 4, 2:10am (America/Sao_Paulo)" -> { resets: 'Dec 4, 2:10am', timeZone: 'America/Sao_Paulo' }
function splitTimeZone(text) {
  if (!text) return { resets: null, timeZone: null }
  const match = TIME_ZONE_SUFFIX.exec(text.trim())
  return match ? { resets: match[1], timeZone: match[2] } : { resets: text.trim(), timeZone: null }
}

// The output of /usage as { plan, limits, note, periods, breakdown }, or null when the text is not one (at least
// one "<label>: N% used" line is required). Lines it does not know are skipped: the CLI may add some.
export function parseUsageReport(text) {
  if (typeof text !== 'string' || !text) return null
  const report = { plan: null, limits: [], note: null, periods: [], breakdown: [] }
  let contributing = false
  let period = null
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const limit = LIMIT_LINE.exec(line.trim())
    if (limit && !period) {
      report.limits.push({ label: limit[1], percent: Number(limit[2]), ...splitTimeZone(limit[3]) })
      continue
    }
    if (CONTRIBUTING_LINE.test(line.trim())) {
      contributing = true
      continue
    }
    const breakdown = BREAKDOWN_LINE.exec(line.trim())
    if (breakdown) {
      report.breakdown = breakdown[1].split(SEP)
      continue
    }
    const header = PERIOD_LINE.exec(line)
    if (header) {
      period = { title: header[1], stats: header[2].split(SEP), tips: [], tops: [] }
      report.periods.push(period)
      continue
    }
    const tip = period && TIP_LINE.exec(line)
    if (tip) {
      const [tipText, ...hint] = tip[2].split(SEP)
      period.tips.push({ percent: Number(tip[1]), text: tipText, hint: hint.join(' · ') || null })
      continue
    }
    const top = period && TOP_LINE.exec(line)
    if (top) {
      period.tops.push({ label: top[1], value: top[2] })
      continue
    }
    if (contributing && !period && !report.note) report.note = line.trim()
    else if (!contributing && report.limits.length === 0 && !report.plan) report.plan = line.trim()
  }
  return report.limits.length > 0 ? report : null
}

// "You've hit your 5-hour limit · resets 2:10am (America/Sao_Paulo)" -> { window, resets, timeZone }, or null.
export function parseUsageLimitNotice(text) {
  if (typeof text !== 'string') return null
  const match = LIMIT_NOTICE.exec(text.trim())
  if (!match) return null
  return { window: match[1], ...splitTimeZone(match[2]) }
}

// The offset (ms) of `timeZone` at the instant `ms`: wall clock there minus UTC. Throws on an unknown zone.
function zoneOffset(ms, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
    }).formatToParts(new Date(ms)).map((part) => [part.type, Number(part.value)]),
  )
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
  return wall - Math.floor(ms / 60000) * 60000
}

// The instant of a wall-clock time in `timeZone` (the offset is taken twice so a DST change in between is honoured).
function zonedInstant(year, month, day, hour, minute, timeZone) {
  const guess = Date.UTC(year, month, day, hour, minute)
  const first = guess - zoneOffset(guess, timeZone)
  return guess - zoneOffset(first, timeZone)
}

function wallDate(ms, timeZone) {
  const shifted = ms + zoneOffset(ms, timeZone)
  const date = new Date(shifted)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth(), day: date.getUTCDate() }
}

// The instant (ms) a reset time of the CLI points to, seen from `fromMs`: "2:10am" is its next occurrence, "Dec 7, 3am"
// that date (next year when it already passed). `timeZone` null = the browser's. Null when it cannot be read.
export function resolveResetTime(resets, timeZone, fromMs) {
  if (typeof resets !== 'string') return null
  const match = RESET_TIME.exec(resets.trim())
  if (!match) return null
  const [, monthName, dayText, hourText, minuteText, meridiem] = match
  const zone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone
  const hour = (Number(hourText) % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0)
  const minute = Number(minuteText ?? 0)
  try {
    const today = wallDate(fromMs, zone)
    if (monthName) {
      const month = MONTHS.indexOf(monthName.toLowerCase())
      if (month < 0) return null
      const instant = zonedInstant(today.year, month, Number(dayText), hour, minute, zone)
      return instant < fromMs ? zonedInstant(today.year + 1, month, Number(dayText), hour, minute, zone) : instant
    }
    const instant = zonedInstant(today.year, today.month, today.day, hour, minute, zone)
    return instant <= fromMs ? zonedInstant(today.year, today.month, today.day + 1, hour, minute, zone) : instant
  } catch {
    return null // an unknown time zone
  }
}
