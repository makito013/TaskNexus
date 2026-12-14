// The clock and the time zone of the SERVER, as the screen knows them. Every time of a schedule and every relative time
// ("em 12 min") follows the server, never the device (decision of the phase 3): a device two hours off must still show the
// right "há 3 min". The module holds the offset of the last answer that carried the server's time, and the zone name of
// the last `schedule-info`. Pure state, no I/O, no React (the hook is useServerClock.js).

const NEGLIGIBLE_SECONDS = 2
const DEVICE_SKEW_NOTICE_SECONDS = 5 * 60

let offsetSeconds = 0
let zoneName = null
const listeners = new Set()

const notify = () => listeners.forEach((listener) => listener())

// An answer that carries the server's time (`generated_at`, `server_now`): the offset is the gap to this device. A gap
// under two seconds is network latency, not a wrong clock, so it counts as zero.
export function noteServerNow(serverEpoch) {
  if (typeof serverEpoch !== 'number' || !Number.isFinite(serverEpoch)) return
  const gap = serverEpoch - Date.now() / 1000
  const next = Math.abs(gap) < NEGLIGIBLE_SECONDS ? 0 : gap
  if (next === offsetSeconds) return
  offsetSeconds = next
  notify()
}

export function noteServerZone(name) {
  const next = typeof name === 'string' && name ? name : null
  if (next === zoneName) return
  zoneName = next
  notify()
}

export const serverNow = () => Date.now() / 1000 + offsetSeconds
export const serverZone = () => zoneName
// Seconds the device is AHEAD of the server (negative: behind).
export const deviceSkewSeconds = () => 0 - offsetSeconds

export function subscribeServerClock(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// For the tests: the state is the module's, so each test starts from the device clock again.
export function resetServerClock() {
  offsetSeconds = 0
  zoneName = null
  notify()
}

// "O relógio deste aparelho está adiantado 2 h em relação ao servidor…", or null when the gap is small.
export function skewSentence(skewSeconds = deviceSkewSeconds()) {
  const abs = Math.abs(skewSeconds)
  if (abs < DEVICE_SKEW_NOTICE_SECONDS) return null
  const minutes = Math.round(abs / 60)
  const amount = minutes < 60 ? `${minutes} min` : minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes / 60} h`
  return `O relógio deste aparelho está ${skewSeconds > 0 ? 'adiantado' : 'atrasado'} ${amount} em relação ao servidor. Os tempos daqui seguem o servidor.`
}

// -- the wall time of the server ---------------------------------------------------------------------------------------

const ISO_LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
const pad = (value) => String(value).padStart(2, '0')

// {year, month, day, hour, minute, weekday (0 = Sunday), offsetMinutes} read off the text of an ISO instant with its
// offset ("2026-12-14T09:00:00-03:00"): the server already did the zone arithmetic, so none is done here.
export function partsFromIso(iso) {
  const match = typeof iso === 'string' ? ISO_LOCAL.exec(iso) : null
  if (!match) return null
  const [, year, month, day, hour, minute, zone] = match.map((item, index) => (index >= 1 && index <= 5 ? Number(item) : item))
  let offsetMinutes = 0
  if (zone && zone !== 'Z') offsetMinutes = (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6)))
  return { year, month, day, hour, minute, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(), offsetMinutes }
}

// The same parts for an epoch in a named zone. `Intl` raises a RangeError for a name the browser does not know (the server
// accepts names such as "Factory"): the caller catches it (contingency C78), and this returns null.
export function partsInZone(epochSeconds, zone) {
  try {
    const found = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(epochSeconds * 1000)).map((part) => [part.type, part.value]))
    const year = Number(found.year)
    const month = Number(found.month)
    const day = Number(found.day)
    const hour = Number(found.hour) % 24
    const minute = Number(found.minute)
    const asUtc = Date.UTC(year, month - 1, day, hour, minute)
    return { year, month, day, hour, minute, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(), offsetMinutes: Math.round((asUtc - Math.floor(epochSeconds / 60) * 60000) / 60000) }
  } catch {
    return null
  }
}

function partsOnDevice(epochSeconds) {
  const date = new Date(epochSeconds * 1000)
  return {
    year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes(),
    weekday: date.getDay(), offsetMinutes: -date.getTimezoneOffset(),
  }
}

const deviceOffsetMinutes = (epochSeconds) => -new Date(epochSeconds * 1000).getTimezoneOffset()

// The parts to show: the ISO text when the server sent one, else the named zone, else (no zone known, or one the browser
// cannot read) the device. `viaServer` says whether the parts are the server's.
function resolveParts(epochSeconds, { iso = null, zone = serverZone() } = {}) {
  const fromIso = partsFromIso(iso)
  if (fromIso) return { parts: fromIso, viaServer: true }
  const fromZone = zone ? partsInZone(epochSeconds, zone) : null
  if (fromZone) return { parts: fromZone, viaServer: true }
  return { parts: partsOnDevice(epochSeconds), viaServer: false }
}

export const SERVER_TIME_SUFFIX = '(hora do servidor)'

const suffixFor = (epochSeconds, { parts, viaServer }) => (viaServer && parts.offsetMinutes !== deviceOffsetMinutes(epochSeconds) ? ` ${SERVER_TIME_SUFFIX}` : '')

// "09:00" in the zone of the server (the device's when the zone is unknown). `withSuffix` adds "(hora do servidor)" when the
// device's own offset differs.
export function formatServerClock(epochSeconds, { iso = null, zone = serverZone(), withSuffix = false } = {}) {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return null
  const resolved = resolveParts(epochSeconds, { iso, zone })
  const text = `${pad(resolved.parts.hour)}:${pad(resolved.parts.minute)}`
  return withSuffix ? `${text}${suffixFor(epochSeconds, resolved)}` : text
}

// "ter, 15/12 às 09:00" (with `withYear`: "ter, 15/12/2026 às 09:00"), followed by "(hora do servidor)" when the device's offset
// differs from the server's at that instant.
export function formatServerWhen(epochSeconds, { iso = null, zone = serverZone(), withYear = false, withSuffix = true } = {}) {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return null
  const resolved = resolveParts(epochSeconds, { iso, zone })
  const { parts } = resolved
  const day = `${pad(parts.day)}/${pad(parts.month)}${withYear ? `/${parts.year}` : ''}`
  return `${WEEKDAYS[parts.weekday]}, ${day} às ${pad(parts.hour)}:${pad(parts.minute)}${withSuffix ? suffixFor(epochSeconds, resolved) : ''}`
}

// "15/12" in the zone of the server (for "hoje"/day comparisons the callers do themselves).
export function serverDateKey(epochSeconds, { zone = serverZone() } = {}) {
  const { parts } = resolveParts(epochSeconds, { zone })
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`
}

// "15/12" in the zone of the server.
export function formatServerDay(epochSeconds, { iso = null, zone = serverZone() } = {}) {
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return null
  const { parts } = resolveParts(epochSeconds, { iso, zone })
  return `${pad(parts.day)}/${pad(parts.month)}`
}
