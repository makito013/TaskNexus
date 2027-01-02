// Dates, numbers, order and search in the language on the screen: the only place with `Intl`, `toLocale*`, `localeCompare` and
// tables of months and weekdays. pt-BR keeps, character by character, the formats the app always had (several differ from the
// ones of `Intl`), written by hand so that they do not depend on the ICU build. The other languages use `Intl`.
//
// The styles say how a value is written, not when: the thresholds of "há 5 min" / "ontem" / the date belong to each screen.
import { getLanguage } from './index.js'
import { BASE_LANGUAGE } from './languages.js'

const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const MONTHS = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
]
// Sunday first, like Date.getDay().
const WEEKDAYS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']

const isBase = () => getLanguage() === BASE_LANGUAGE
const two = (value) => String(value).padStart(2, '0')
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1)

// -- instances of Intl, one per language and style: creating one costs far more than using it --------------------------

const instances = new Map()

function instanceOf(style, create) {
  const language = getLanguage()
  const key = `${language} ${style}`
  if (!instances.has(key)) instances.set(key, create(language))
  return instances.get(key)
}

const DATE_STYLES = {
  dayMonth: { day: 'numeric', month: 'short' },
  dayMonthYear: { day: 'numeric', month: 'short', year: 'numeric' },
  weekdayDayMonth: { weekday: 'short', day: 'numeric', month: 'short' },
  long: { weekday: 'long', day: 'numeric', month: 'long' },
  longYear: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
  weekdayLong: { weekday: 'long' },
  weekdayShort: { weekday: 'short' },
  numeric: { day: '2-digit', month: '2-digit', year: 'numeric' },
  numericDayMonth: { day: '2-digit', month: '2-digit' },
  clock: { hour: '2-digit', minute: '2-digit' },
  dateTime: { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' },
}

const withIntl = (style, date) => (
  instanceOf(style, (language) => new Intl.DateTimeFormat(language, DATE_STYLES[style])).format(date)
)

// -- dates (a Date, read in local time) --------------------------------------------------------------------------------

const sameYear = (date, today) => date.getFullYear() === today.getFullYear()

// "8 out", and "8 out 2027" in another year.
export function dueShort(date, today = new Date()) {
  const withYear = !sameYear(date, today)
  if (!isBase()) return withIntl(withYear ? 'dayMonthYear' : 'dayMonth', date)
  const text = `${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`
  return withYear ? `${text} ${date.getFullYear()}` : text
}

// "Quinta, 8 de outubro", and "… de 2027" in another year.
export function dueLong(date, today = new Date()) {
  const withYear = !sameYear(date, today)
  if (!isBase()) return withIntl(withYear ? 'longYear' : 'long', date)
  const text = `${weekday(date)}, ${date.getDate()} de ${MONTHS[date.getMonth()]}`
  return withYear ? `${text} de ${date.getFullYear()}` : text
}

// "Quinta".
export function weekday(date) {
  return isBase() ? capitalize(WEEKDAYS[date.getDay()].replace('-feira', '')) : withIntl('weekdayLong', date)
}

// The name of a weekday with no date, from its ISO number, 1 (Monday) to 7 (Sunday): "seg", or "segunda-feira" with `long`.
export function weekdayName(isoWeekday, { long = false } = {}) {
  if (isBase()) return (long ? WEEKDAYS : WEEKDAYS_SHORT)[isoWeekday % 7]
  // January 1st, 2024 was a Monday.
  return withIntl(long ? 'weekdayLong' : 'weekdayShort', new Date(2024, 0, isoWeekday))
}

// "8 de out."
export function dayMonth(date) {
  return isBase() ? `${date.getDate()} de ${MONTHS_SHORT[date.getMonth()]}.` : withIntl('dayMonth', date)
}

// "qui., 8 de out."
export function weekdayDayMonth(date) {
  return isBase() ? `${WEEKDAYS_SHORT[date.getDay()]}., ${dayMonth(date)}` : withIntl('weekdayDayMonth', date)
}

// "08/10".
export function numericDayMonth(date) {
  return isBase() ? `${two(date.getDate())}/${two(date.getMonth() + 1)}` : withIntl('numericDayMonth', date)
}

// "08/10/2026".
export function numericDate(date) {
  return isBase() ? `${numericDayMonth(date)}/${date.getFullYear()}` : withIntl('numeric', date)
}

// "14:30".
export function clock(date) {
  return isBase() ? `${two(date.getHours())}:${two(date.getMinutes())}` : withIntl('clock', date)
}

// "08/10/2026 14:30".
export function dateTime(date) {
  return isBase() ? `${numericDate(date)} ${clock(date)}` : withIntl('dateTime', date)
}

// -- distances in time -------------------------------------------------------------------------------------------------

const relative = (numeric) => instanceOf(`relative ${numeric}`, (language) => (
  new Intl.RelativeTimeFormat(language, { numeric, style: 'short' })
))

const BASE_UNITS = { minute: 'min', hour: 'h', day: 'd' }

// "há 5 min", "há 2 h", "há 3 d"; positive is the future: "em 5 min". `unit`: 'minute' | 'hour' | 'day'. With `long` the day is
// spelled out: "há 3 dias".
export function relativeTime(value, unit, { long = false } = {}) {
  if (!isBase()) return relative('always').format(value, unit)
  const amount = Math.abs(value)
  const word = long && unit === 'day' ? (amount === 1 ? 'dia' : 'dias') : BASE_UNITS[unit]
  return `${value > 0 ? 'em' : 'há'} ${amount} ${word}`
}

// "agora".
export function relativeNow() {
  return isBase() ? 'agora' : relative('auto').format(0, 'second')
}

const BASE_DAYS = { [-1]: 'ontem', 0: 'hoje', 1: 'amanhã' }

// "ontem" (-1), "hoje" (0), "amanhã" (1).
export function relativeDay(offset) {
  return isBase() ? BASE_DAYS[offset] : relative('auto').format(offset, 'day')
}

// -- numbers -----------------------------------------------------------------------------------------------------------

// "12.345".
export function number(value) {
  return instanceOf('number', (language) => new Intl.NumberFormat(language)).format(value)
}

// "1,5": a fixed number of decimal places.
export function decimal(value, digits = 1) {
  if (isBase()) return value.toFixed(digits).replace('.', ',')
  return instanceOf(`decimal ${digits}`, (language) => (
    new Intl.NumberFormat(language, { minimumFractionDigits: digits, maximumFractionDigits: digits })
  )).format(value)
}

// "US$ 0,42": what a turn cost, always in dollars.
export function currency(value) {
  if (isBase()) return `US$ ${decimal(value, 2)}`
  return instanceOf('currency', (language) => new Intl.NumberFormat(language, { style: 'currency', currency: 'USD' })).format(value)
}

// "820 B", "1,5 KB", "12 MB".
export function fileSize(bytes) {
  if (!Number.isFinite(bytes)) return ''
  const units = getLanguage() === 'fr' ? ['o', 'Ko', 'Mo', 'Go'] : ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : decimal(value, value < 10 ? 1 : 0)} ${units[unit]}`
}

// -- order and search --------------------------------------------------------------------------------------------------

// Alphabetical order of the language: "Eau", "Été", "Zèbre".
export function compareText(a, b) {
  return instanceOf('order', (language) => new Intl.Collator(language)).compare(a, b)
}

// The same, but accents and case do not count and numbers compare by value ("item 2" before "item 10").
export function compareNatural(a, b) {
  const collator = instanceOf('natural order', (language) => new Intl.Collator(language, { sensitivity: 'base', numeric: true }))
  return collator.compare(foldText(a), foldText(b))
}

const COMBINING_MARKS = /[\u0300-\u036f]/g

// Text to search in: "ete" finds "Été".
export function foldText(text) {
  return String(text ?? '').normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase()
}

// Lower case by the rules of the language, keeping the accents.
export function lowerText(text) {
  return String(text ?? '').toLocaleLowerCase(getLanguage())
}
