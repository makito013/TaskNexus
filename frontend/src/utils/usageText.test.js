import { describe, it, expect } from 'vitest'
import { parseUsageLimitNotice, parseUsageReport, resolveResetTime } from './usageText.js'

// Verbatim (but trimmed) from a real chat: the CLI separates fields with a middle dot.
const USAGE = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 100% used · resets Dec 4, 2:10am (America/Sao_Paulo)',
  'Current week (all models): 38% used · resets Dec 7, 3am (America/Sao_Paulo)',
  '',
  "What's contributing to your usage?",
  'Approximate · sessions on this machine only · shares overlap',
  '',
  'Last 24h · 1897 requests · 44 sessions',
  '  66%  Start fresh when you switch tasks · run /clear',
  '  15%  Run fewer sessions at once · up to 5 at once',
  '  Top skills: /superpowers:using-superpowers 8%, /portuguese-writing 5%',
  '  Top plugins: superpowers 9%',
  '',
  'Last 7d · 7342 requests · 265 sessions',
  '  56%  Start fresh when you switch tasks · run /clear',
  '',
  'breakdown · opus: 100% · haiku: 0% · cache hit: 95%',
].join('\n')

describe('parseUsageReport', () => {
  it('reads the plan, the limits, the periods and the breakdown of /usage', () => {
    const report = parseUsageReport(USAGE)

    expect(report.plan).toBe('You are currently using your subscription to power your Claude Code usage')
    expect(report.limits).toEqual([
      { label: 'Current session', percent: 100, resets: 'Dec 4, 2:10am', timeZone: 'America/Sao_Paulo' },
      { label: 'Current week (all models)', percent: 38, resets: 'Dec 7, 3am', timeZone: 'America/Sao_Paulo' },
    ])
    expect(report.note).toBe('Approximate · sessions on this machine only · shares overlap')
    expect(report.periods).toHaveLength(2)
    expect(report.periods[0]).toEqual({
      title: 'Last 24h',
      stats: ['1897 requests', '44 sessions'],
      tips: [
        { percent: 66, text: 'Start fresh when you switch tasks', hint: 'run /clear' },
        { percent: 15, text: 'Run fewer sessions at once', hint: 'up to 5 at once' },
      ],
      tops: [
        { label: 'Top skills', value: '/superpowers:using-superpowers 8%, /portuguese-writing 5%' },
        { label: 'Top plugins', value: 'superpowers 9%' },
      ],
    })
    expect(report.periods[1].tips).toEqual([{ percent: 56, text: 'Start fresh when you switch tasks', hint: 'run /clear' }])
    expect(report.breakdown).toEqual(['opus: 100%', 'haiku: 0%', 'cache hit: 95%'])
  })

  it('accepts a limit without a reset time and a decimal percentage', () => {
    const report = parseUsageReport('Current session: 12.5% used')

    expect(report.limits).toEqual([{ label: 'Current session', percent: 12.5, resets: null, timeZone: null }])
    expect(report.periods).toEqual([])
  })

  it('returns null for any other text', () => {
    expect(parseUsageReport('## Context Usage\n\n| a | b |')).toBeNull()
    expect(parseUsageReport('')).toBeNull()
    expect(parseUsageReport(null)).toBeNull()
  })
})

describe('parseUsageLimitNotice', () => {
  it('reads the window and the reset time of the notice the CLI sends when a limit is hit', () => {
    expect(parseUsageLimitNotice("You've hit your 5-hour limit · resets 2:10am (America/Sao_Paulo)")).toEqual({
      window: '5-hour', resets: '2:10am', timeZone: 'America/Sao_Paulo',
    })
    expect(parseUsageLimitNotice("You've hit your weekly limit · resets Dec 7, 3am (America/Sao_Paulo)")).toEqual({
      window: 'weekly', resets: 'Dec 7, 3am', timeZone: 'America/Sao_Paulo',
    })
  })

  it('accepts a notice without a time zone', () => {
    expect(parseUsageLimitNotice("You've hit your 5-hour limit · resets 11pm")).toEqual({ window: '5-hour', resets: '11pm', timeZone: null })
  })

  it('returns null for any other text', () => {
    expect(parseUsageLimitNotice('No response requested.')).toBeNull()
    expect(parseUsageLimitNotice(USAGE)).toBeNull()
  })
})

describe('resolveResetTime', () => {
  // 2026-12-03 22:00 in São Paulo (UTC-3, no daylight saving time) = 2026-12-04 01:00 UTC.
  const from = Date.UTC(2026, 11, 4, 1, 0)

  it('resolves a time of day to its next occurrence in the given time zone', () => {
    expect(resolveResetTime('2:10am', 'America/Sao_Paulo', from)).toBe(Date.UTC(2026, 11, 4, 5, 10))
    expect(resolveResetTime('11pm', 'America/Sao_Paulo', from)).toBe(Date.UTC(2026, 11, 4, 2, 0))
    expect(resolveResetTime('12am', 'America/Sao_Paulo', from)).toBe(Date.UTC(2026, 11, 4, 3, 0))
    expect(resolveResetTime('12:30pm', 'America/Sao_Paulo', from)).toBe(Date.UTC(2026, 11, 4, 15, 30))
  })

  it('resolves a date and time, rolling to the next year when the date already passed', () => {
    expect(resolveResetTime('Dec 7, 3am', 'America/Sao_Paulo', from)).toBe(Date.UTC(2026, 11, 7, 6, 0))
    expect(resolveResetTime('Jan 2, 3am', 'America/Sao_Paulo', from)).toBe(Date.UTC(2027, 0, 2, 6, 0))
  })

  it('returns null for text it cannot read or an unknown time zone', () => {
    expect(resolveResetTime('soon', 'America/Sao_Paulo', from)).toBeNull()
    expect(resolveResetTime('2:10am', 'Not/A_Zone', from)).toBeNull()
    expect(resolveResetTime(null, null, from)).toBeNull()
  })
})
