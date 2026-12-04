// Portuguese labels for what the CLI prints in English for /usage and for a usage limit (usageText.js reads it).
// Anything not known keeps the CLI's own words.

export function limitLabel(label) {
  if (/^current session$/i.test(label)) return 'Sessão atual'
  const week = /^current week\s*\((.+)\)$/i.exec(label)
  if (week) return /^all models$/i.test(week[1]) ? 'Semana (todos os modelos)' : `Semana (${week[1]})`
  if (/^current week$/i.test(label)) return 'Semana'
  return label
}

export function periodTitle(title) {
  const match = /^last\s+(\d+)\s*([hd])$/i.exec(title)
  if (!match) return title
  const amount = Number(match[1])
  return match[2].toLowerCase() === 'h' ? `Últimas ${amount}h` : `Últimos ${amount} ${amount === 1 ? 'dia' : 'dias'}`
}

// The window of a limit, from the notice ("5-hour", "weekly") or the rate_limit frame ("five_hour", "seven_day_opus").
export function limitWindowTitle(window) {
  const text = String(window ?? '').toLowerCase()
  const model = /opus/.test(text) ? ' do Opus' : /sonnet/.test(text) ? ' do Sonnet' : ''
  if (/5-hour|five_hour/.test(text)) return 'Limite de 5 horas atingido'
  if (/week|seven_day/.test(text)) return `Limite semanal${model} atingido`
  return 'Limite de uso atingido'
}

const TIME = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' })
const DAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' })

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

// "às 02:10" today, "amanhã às 02:10", "dom., 7 de dez. às 03:00" further away (the browser's time zone).
export function formatResetAt(resetsAt, nowMs) {
  const at = new Date(resetsAt)
  const now = new Date(nowMs)
  const tomorrow = new Date(nowMs)
  tomorrow.setDate(tomorrow.getDate() + 1)
  const time = `às ${TIME.format(at)}`
  if (sameDay(at, now)) return time
  if (sameDay(at, tomorrow)) return `amanhã ${time}`
  return `${DAY.format(at)} ${time}`
}

// "em 45 min", "em 1h 20min", "em 2 dias".
export function formatRemaining(ms) {
  const minutes = Math.max(0, Math.ceil(ms / 60000))
  if (minutes < 1) return 'em menos de 1 min'
  if (minutes < 60) return `em ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    const rest = minutes % 60
    return rest ? `em ${hours}h ${rest}min` : `em ${hours}h`
  }
  const days = Math.floor(hours / 24)
  return `em ${days} ${days === 1 ? 'dia' : 'dias'}`
}

// The tone of a usage bar: calm, close to the limit, at the limit.
export function usageTone(percent) {
  if (percent >= 90) return 'danger'
  if (percent >= 70) return 'fin'
  return 'kan'
}
