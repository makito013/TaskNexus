import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetServerClock, noteServerZone } from '../automations/serverClock.js'
import { occurrenceNote, originLabel, rowCaption } from './activityModel.js'

describe('the occurrence of a time run in the activity model', () => {
  beforeEach(() => noteServerZone('America/Sao_Paulo'))
  afterEach(resetServerClock)

  const base = { kind: 'run', trigger_source: 'schedule', occurrence_at: 1797249600, started_at: 1797249600 + 2, agent_kind: 'claude' }

  it('says the occurrence hour in the server zone, without the late part when on time', () => {
    expect(occurrenceNote(base)).toBe('ocorrência das 09:00')
  })

  it('says when it ran late (more than a minute)', () => {
    const late = { ...base, started_at: 1797249600 + 180 }
    expect(occurrenceNote(late)).toBe('ocorrência das 09:00, rodou às 09:03')
    expect(occurrenceNote({ ...base, started_at: 1797249600 + 60 })).toBe('ocorrência das 09:00')
  })

  it('says nothing for a run that is not from a schedule, has no occurrence, or is not a run', () => {
    expect(occurrenceNote({ ...base, trigger_source: 'manual' })).toBeNull()
    expect(occurrenceNote({ ...base, occurrence_at: undefined })).toBeNull()
    expect(occurrenceNote({ ...base, kind: 'chat' })).toBeNull()
    expect(occurrenceNote(null)).toBeNull()
  })

  it('names the origin and builds the caption of the grid panel', () => {
    expect(originLabel(base)).toBe('Automação agendada')
    expect(originLabel({ ...base, trigger_source: 'card_event' })).toBe('Automação')
    expect(rowCaption(base)).toBe('Automação agendada · ocorrência das 09:00 · Claude')
  })

  it('does not throw for a zone the browser cannot read (C78)', () => {
    noteServerZone('Nowhere/Nothing')
    expect(() => occurrenceNote(base)).not.toThrow()
    expect(occurrenceNote(base)).toMatch(/^ocorrência das \d{2}:\d{2}$/)
  })
})
