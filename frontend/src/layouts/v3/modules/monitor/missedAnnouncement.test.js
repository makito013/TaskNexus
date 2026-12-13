import { describe, expect, it } from 'vitest'
import { missedSentence, newMissedOccurrences } from './MonitorScreen.jsx'

const missed = (id, at) => ({ automation_id: id, name: `Auto ${id}`, last_run: { failure_kind: 'schedule_missed', occurrence_at: at } })

describe('missed occurrence announcement', () => {
  it('announces nothing for what the first read already held', () => {
    const seen = new Set()
    newMissedOccurrences([missed(1, 100)], seen)
    expect(newMissedOccurrences([missed(1, 100)], seen)).toEqual([])
  })

  it('announces a new occurrence once, keyed by automation and occurrence', () => {
    const seen = new Set()
    newMissedOccurrences([missed(1, 100)], seen)
    const fresh = newMissedOccurrences([missed(1, 100), missed(1, 200)], seen)
    expect(fresh).toHaveLength(1)
    expect(newMissedOccurrences([missed(1, 200)], seen)).toEqual([])
    expect(missedSentence(fresh)).toBe('Auto 1: um horário foi perdido e não rodou.')
  })

  it('makes one sentence with a count for several in one read', () => {
    expect(missedSentence([missed(1, 1), missed(2, 1)])).toBe('2 horários foram perdidos e não rodaram.')
    expect(missedSentence([])).toBeNull()
  })
})
