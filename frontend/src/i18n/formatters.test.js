import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import {
  clock, compareNatural, compareText, currency, dateTime, dayMonth, decimal, dueLong, dueShort, fileSize, foldText, lowerText,
  number, numericDate, numericDayMonth, relativeDay, relativeNow, relativeTime, weekday, weekdayDayMonth, weekdayName,
} from './formatters.js'
import { showLanguage } from './index.js'
import { BASE_LANGUAGE } from './languages.js'

// Thursday, October 8th, 2026, 09:05.
const DATE = new Date(2026, 9, 8, 9, 5)
const THAT_YEAR = new Date(2026, 0, 1)
const NEXT_YEAR = new Date(2027, 0, 1)
// The spaces of Intl vary with the ICU build.
const plain = (text) => text.replace(/[\u00a0\u202f]/g, ' ')

afterEach(async () => {
  await showLanguage(BASE_LANGUAGE)
})

describe('pt-BR keeps the formats of the app', () => {
  it.each([
    [() => dueShort(DATE, THAT_YEAR), '8 out'],
    [() => dueShort(DATE, NEXT_YEAR), '8 out 2026'],
    [() => dueLong(DATE, THAT_YEAR), 'Quinta, 8 de outubro'],
    [() => dueLong(DATE, NEXT_YEAR), 'Quinta, 8 de outubro de 2026'],
    [() => weekday(DATE), 'Quinta'],
    [() => weekday(new Date(2026, 9, 11)), 'Domingo'],
    [() => weekdayName(1), 'seg'],
    [() => weekdayName(7), 'dom'],
    [() => weekdayName(2, { long: true }), 'terça-feira'],
    [() => dayMonth(DATE), '8 de out.'],
    [() => weekdayDayMonth(DATE), 'qui., 8 de out.'],
    [() => numericDayMonth(DATE), '08/10'],
    [() => numericDate(DATE), '08/10/2026'],
    [() => clock(DATE), '09:05'],
    [() => dateTime(DATE), '08/10/2026 09:05'],
    [() => relativeTime(-5, 'minute'), 'há 5 min'],
    [() => relativeTime(-2, 'hour'), 'há 2 h'],
    [() => relativeTime(-3, 'day'), 'há 3 d'],
    [() => relativeTime(-3, 'day', { long: true }), 'há 3 dias'],
    [() => relativeTime(1, 'day', { long: true }), 'em 1 dia'],
    [() => relativeNow(), 'agora'],
    [() => [-1, 0, 1].map(relativeDay).join(), 'ontem,hoje,amanhã'],
    [() => number(12345), '12.345'],
    [() => decimal(1234.56), '1234,6'],
    [() => currency(0.4), 'US$ 0,40'],
    [() => fileSize(820), '820 B'],
    [() => fileSize(1536), '1,5 KB'],
    [() => fileSize(12 * 1024 * 1024), '12 MB'],
    [() => fileSize(5000 * 1024 ** 3), '5000 GB'],
    [() => fileSize(NaN), ''],
  ])('%s', (format, text) => expect(format()).toBe(text))

  it('writes the weekday and day like Intl, the format it had before', () => {
    const before = new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: 'numeric', month: 'short' })
    for (let day = 1; day <= 7; day += 1) {
      const date = new Date(2026, day, day)
      expect(weekdayDayMonth(date)).toBe(before.format(date))
    }
  })
})

describe('the other languages', () => {
  it('formats in English', async () => {
    await showLanguage('en')
    expect(dueShort(DATE, THAT_YEAR)).toBe('Oct 8')
    expect(dueShort(DATE, NEXT_YEAR)).toBe('Oct 8, 2026')
    expect(dueLong(DATE, THAT_YEAR)).toBe('Thursday, October 8')
    expect(weekdayName(1)).toBe('Mon')
    expect(weekdayName(7, { long: true })).toBe('Sunday')
    expect(plain(clock(DATE))).toBe('09:05 AM')
    expect(relativeTime(-3, 'day')).toBe('3 days ago')
    expect(relativeNow()).toBe('now')
    expect(relativeDay(-1)).toBe('yesterday')
    expect(number(12345)).toBe('12,345')
    expect(currency(0.4)).toBe('$0.40')
    expect(fileSize(1536)).toBe('1.5 KB')
  })

  it.each([['es', '12.345'], ['fr', '12 345'], ['it', '12.345'], ['pt-PT', '12 345'], ['zh-CN', '12,345']])(
    'groups thousands in %s',
    async (language, text) => {
      await showLanguage(language)
      expect(plain(number(12345))).toBe(text)
    },
  )

  it('orders and searches in French', async () => {
    await showLanguage('fr')
    expect(['Zèbre', 'Été', 'Eau'].sort(compareText)).toEqual(['Eau', 'Été', 'Zèbre'])
    expect(foldText('Été')).toContain('ete')
    expect(fileSize(1536)).toBe('1,5 Ko')
  })
})

it('compares names by value of their numbers, without accents and case', () => {
  expect(['Item 10', 'ítem 2', 'item 1'].sort(compareNatural)).toEqual(['item 1', 'ítem 2', 'Item 10'])
  expect(lowerText('AÇÃO')).toBe('ação')
})

it('creates one Intl instance per language and style', async () => {
  let created = 0
  const { NumberFormat } = Intl
  Intl.NumberFormat = class extends NumberFormat {
    constructor(...args) {
      super(...args)
      created += 1
    }
  }
  onTestFinished(() => { Intl.NumberFormat = NumberFormat })
  await showLanguage('it')
  for (let index = 0; index < 50; index += 1) decimal(index, 3)
  expect(created).toBe(1)
  await showLanguage('es')
  decimal(1, 3)
  expect(created).toBe(2)
})
