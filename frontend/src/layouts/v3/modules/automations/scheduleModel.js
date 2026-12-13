// What a time trigger is, in words and in form fields. Pure: no React, no I/O, no clock. The server owns the rules (the
// kinds, the limits, every instant); this file only owns the words, the shape of the form and the conversion between
// the form and the `trigger_config` of the contract (C17).

export const SCHEDULE_KINDS = ['once', 'interval', 'daily', 'weekly', 'before_due']
export const isScheduleKind = (value) => SCHEDULE_KINDS.includes(value)
// Only `before_due` has a card (the others fire with nothing but the date and the run id).
export const kindHasCard = (kind) => kind === 'before_due'
// The wall-clock kinds depend on the zone of the server; `interval` is absolute time.
export const kindNeedsZone = (kind) => isScheduleKind(kind) && kind !== 'interval'

export const SCHEDULE_OPTION_LABELS = {
  once: 'Uma vez, numa data e hora',
  interval: 'A cada N minutos, horas ou dias',
  daily: 'Todo dia, num horário',
  weekly: 'Toda semana, em dias escolhidos',
  before_due: 'N dias antes do prazo do card',
}

// ISO weekday 1 (Monday) .. 7 (Sunday).
export const WEEKDAY_SHORT = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom']
export const WEEKDAY_LONG = ['segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado', 'domingo']
export const WORKDAYS = [1, 2, 3, 4, 5]

export const DEFAULT_SCHEDULE_LIMITS = {
  interval_minutes: { min: 10, max: 10080 },
  days_before: { min: 0, max: 365 },
  preview_count: 5,
  pending_max: 200,
  missed_window_seconds: 86400,
  default_at: '09:00',
}

// The limits the server answered (`capabilities.limits.schedule`), or the ones of the contract when it sent none.
export function scheduleLimits(capabilities) {
  const sent = capabilities?.limits?.schedule ?? {}
  return {
    ...DEFAULT_SCHEDULE_LIMITS,
    ...sent,
    interval_minutes: { ...DEFAULT_SCHEDULE_LIMITS.interval_minutes, ...(sent.interval_minutes ?? {}) },
    days_before: { ...DEFAULT_SCHEDULE_LIMITS.days_before, ...(sent.days_before ?? {}) },
  }
}

// The kinds the server offers, in the order of the contract; none when it listed none (a server without time triggers).
export const offeredKinds = (capabilities) => {
  const sent = capabilities?.schedule_kinds
  return Array.isArray(sent) ? SCHEDULE_KINDS.filter((kind) => sent.includes(kind)) : []
}

// The entry of `capabilities.triggers` that lists the variables of a kind: `before_due` has its own, the others share one.
export const triggerKeyOfKind = (kind) => (kind === 'before_due' ? 'before_due' : 'schedule')

// -- the fields of the form -----------------------------------------------------------------------------------------

export const INTERVAL_UNITS = [
  { id: 'min', label: 'minutos', minutes: 1 },
  { id: 'h', label: 'horas', minutes: 60 },
  { id: 'd', label: 'dias', minutes: 1440 },
]

export function emptySchedule(capabilities) {
  return {
    date: '',
    at: scheduleLimits(capabilities).default_at,
    everyValue: '',
    everyUnit: 'min',
    weekdays: [],
    daysBefore: '1',
    columns: [],
    skipMissed: false,
  }
}

export const intervalMinutes = (value, unit) => {
  const factor = INTERVAL_UNITS.find((item) => item.id === unit)?.minutes ?? 1
  return /^\d+$/.test(String(value).trim()) ? Number(value) * factor : null
}

// 90 -> { value: '90', unit: 'min' }; 120 -> { value: '2', unit: 'h' }; 1440 -> { value: '1', unit: 'd' } (the largest unit that divides it).
export function intervalFields(minutes) {
  if (!Number.isInteger(minutes) || minutes <= 0) return { everyValue: '', everyUnit: 'min' }
  const unit = [...INTERVAL_UNITS].reverse().find((item) => minutes % item.minutes === 0) ?? INTERVAL_UNITS[0]
  return { everyValue: String(minutes / unit.minutes), everyUnit: unit.id }
}

// The form of an automation that is saved: the fields of the `trigger_config` of its kind.
export function scheduleFromConfig(config, capabilities) {
  const base = emptySchedule(capabilities)
  if (!config || typeof config !== 'object') return base
  return {
    ...base,
    date: config.date ?? '',
    at: config.at ?? (config.kind === 'before_due' ? base.at : ''),
    ...(config.every_minutes !== undefined ? intervalFields(config.every_minutes) : {}),
    weekdays: [...(config.weekdays ?? [])].sort((a, b) => a - b),
    daysBefore: config.days_before !== undefined && config.days_before !== null ? String(config.days_before) : '',
    columns: [...(config.columns ?? [])],
    skipMissed: Boolean(config.skip_missed),
  }
}

// The `trigger_config` the form says, or null while a field the kind needs is not a usable value yet. Only what the kind
// takes travels (the server refuses a field of another kind); `skip_missed` is always sent.
export function scheduleConfigOf(kind, fields) {
  if (!isScheduleKind(kind)) return null
  const config = { kind, skip_missed: Boolean(fields.skipMissed) }
  if (kind === 'once') {
    if (!fields.date || !fields.at) return null
    return { ...config, date: fields.date, at: fields.at }
  }
  if (kind === 'interval') {
    const minutes = intervalMinutes(fields.everyValue, fields.everyUnit)
    return minutes === null ? null : { ...config, every_minutes: minutes }
  }
  if (kind === 'daily') return fields.at ? { ...config, at: fields.at } : null
  if (kind === 'weekly') {
    if (!fields.at || fields.weekdays.length === 0) return null
    return { ...config, weekdays: [...fields.weekdays].sort((a, b) => a - b), at: fields.at }
  }
  if (!/^\d+$/.test(String(fields.daysBefore).trim())) return null
  const due = { ...config, days_before: Number(fields.daysBefore) }
  if (fields.at) due.at = fields.at
  if (fields.columns.length > 0) due.columns = [...fields.columns]
  return due
}

export const isValidClock = (text) => /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(String(text ?? ''))

// -- the words ------------------------------------------------------------------------------------------------------


function dateText(isoDate) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate ?? ''))
  return match ? `${match[3]}/${match[2]}/${match[1]}` : null
}

// "30 min", "1 h 30 min", "2 h", "1 dia", "2 dias".
export function intervalText(minutes) {
  if (!Number.isInteger(minutes) || minutes <= 0) return null
  if (minutes < 60) return `${minutes} min`
  if (minutes % 1440 === 0) {
    const days = minutes / 1440
    return `${days} ${days === 1 ? 'dia' : 'dias'}`
  }
  const rest = minutes % 60
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`
}

export function weekdaysText(weekdays) {
  const days = [...new Set(weekdays)].sort((a, b) => a - b)
  if (days.length === 0) return null
  if (days.length === 7) return 'todo dia'
  if (days.join() === WORKDAYS.join()) return 'nos dias úteis'
  if (days.join() === '6,7') return 'nos fins de semana'
  const names = days.map((day) => WEEKDAY_SHORT[day - 1])
  return `toda ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} e ${names.at(-1)}`}`
}

const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1)

// The whole trigger as one oration ("Todo dia às 09:00", "A cada 30 min", "2 dias antes do prazo de um card, às 09:00"), from
// a `trigger_config` of the contract (a saved automation) — or null while the config is incomplete.
export function schedulePhrase(config, { defaultAt = DEFAULT_SCHEDULE_LIMITS.default_at } = {}) {
  if (!config || !isScheduleKind(config.kind)) return null
  const at = config.at ?? (config.kind === 'before_due' ? defaultAt : null)
  switch (config.kind) {
    case 'once': {
      const date = dateText(config.date)
      return date && at ? `Em ${date} às ${at}` : null
    }
    case 'interval': {
      const text = intervalText(config.every_minutes)
      return text ? `A cada ${text}` : null
    }
    case 'daily':
      return at ? `Todo dia às ${at}` : null
    case 'weekly': {
      const days = weekdaysText(config.weekdays ?? [])
      return days && at ? `${capitalize(days)} às ${at}` : null
    }
    default: {
      const days = config.days_before
      if (!Number.isInteger(days) || days < 0 || !at) return null
      if (days === 0) return `No dia do prazo de um card, às ${at}`
      return `${days} ${days === 1 ? 'dia' : 'dias'} antes do prazo de um card, às ${at}`
    }
  }
}

// The same oration for the form in the editor (the fields as the person typed them).
export const formSchedulePhrase = (kind, fields, options) => schedulePhrase(scheduleConfigOf(kind, fields), options)

// The origin of a run fired by time, in short ("Todo dia às 09:00", "Horário marcado (25/12 às 09:00)", "2 dias antes do
// prazo (2026-12-17) · card #132"), from its `trigger_detail` and, when the run carries it, the rule of the snapshot.
export function scheduleOriginText(detail, rule = null) {
  const kind = detail?.kind ?? rule?.kind
  if (!isScheduleKind(kind)) return 'horário'
  if (kind === 'once') {
    const date = rule?.date ? dateText(rule.date)?.slice(0, 5) : null
    return date && rule?.at ? `Horário marcado (${date} às ${rule.at})` : 'Horário marcado'
  }
  if (kind === 'interval') {
    const text = intervalText(rule?.every_minutes)
    return text ? `A cada ${text}` : 'A cada intervalo'
  }
  if (kind === 'daily') return rule?.at ? `Todo dia às ${rule.at}` : 'Todo dia'
  if (kind === 'weekly') return 'Toda semana'
  const days = rule?.days_before
  const lead = Number.isInteger(days) ? (days === 0 ? 'No dia do prazo' : `${days} ${days === 1 ? 'dia' : 'dias'} antes do prazo`) : 'Antes do prazo'
  return `${lead}${detail?.due_date ? ` (${detail.due_date})` : ''}`
}

