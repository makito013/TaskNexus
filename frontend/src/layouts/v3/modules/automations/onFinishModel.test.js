import { describe, it, expect } from 'vitest'
import { onFinishRows } from './onFinishModel.js'

const config = { notify: true, move_to_column: 'review', custom: 'x' }

describe('onFinishRows of a skipped run', () => {
  it('says nothing ran: notify does not apply, the move and the custom step did not run', () => {
    const rows = onFinishRows({ status: 'skipped', warnings: [] }, config)
    expect(rows.find((row) => row.label === 'Avisar').value).toBe('não se aplica (a execução foi pulada)')
    expect(rows.find((row) => row.label === 'Mover o card').value).toBe('não rodou (a execução foi pulada)')
    expect(rows.find((row) => row.label === 'Comando personalizado').value).toBe('não rodou (a execução foi pulada)')
  })

  it('still says "feito" for a run that ended well', () => {
    expect(onFinishRows({ status: 'succeeded', warnings: [] }, { notify: true }).at(0).value).toBe('feito')
  })
})

describe('onFinishRows of the removed custom step', () => {
  const value = (run) => onFinishRows(run, { custom: 'x' }).at(0).value

  it('keeps what an old run did', () => {
    expect(value({ status: 'succeeded', on_finish_state: 'done', warnings: [] })).toBe('terminou')
  })

  it('does not claim a run queued before the removal ran it', () => {
    expect(value({ status: 'succeeded', on_finish_state: null, warnings: [] })).toBe('não rodou (o passo foi removido)')
  })
})

describe('onFinishRows and the column the card was left in', () => {
  const label = (slug) => slug.toUpperCase()
  const rows = (run, config) => onFinishRows({ warnings: [], ...run }, config, label).map((row) => [row.label, row.value])

  it('says it for a run that only moved at the start, once the run is over', () => {
    expect(rows({ status: 'failed', card_column: 'doing' }, {})).toEqual([['Card deixado em', 'DOING']])
    expect(rows({ status: 'running', card_column: 'doing' }, {})).toEqual([])
    expect(rows({ status: 'running', card_column: 'doing' }, undefined)).toEqual([])
  })

  it('replaces the configured destination by the column the card was left in', () => {
    expect(rows({ status: 'succeeded', card_column: 'asks' }, { move_by_questions: { open: 'asks', none: 'done' } })).toEqual([['Card deixado em', 'ASKS']])
    expect(rows({ status: 'failed', card_column: 'broken' }, { move_on_failure: 'broken' })).toEqual([['Card deixado em', 'BROKEN']])
  })

  it('does not claim a column after the card was taken elsewhere', () => {
    const run = { status: 'succeeded', card_column: 'doing', warnings: [{ code: 'move_skipped', reason: 'not_in_column' }] }
    expect(rows(run, { move_to_column: 'done' })).toEqual([['Mover o card', 'pulado: o card já tinha saído da coluna']])
  })

  it('keeps the skip and the column when the card did stay where the automation left it', () => {
    const run = { status: 'succeeded', card_column: 'doing', warnings: [{ code: 'move_skipped', reason: 'column_gone' }] }
    expect(rows(run, { move_to_column: 'done' })).toEqual([
      ['Mover o card', 'pulado: a coluna de destino não existe mais'], ['Card deixado em', 'DOING'],
    ])
  })

  it('does not say the move failed when the card is in its destination', () => {
    const warnings = [{ code: 'on_finish_failed', step: 'notify' }]
    expect(rows({ status: 'succeeded_with_warnings', card_column: 'done', warnings }, { move_to_column: 'done' })).toEqual([['Card deixado em', 'DONE']])
    expect(rows({ status: 'succeeded_with_warnings', card_column: 'doing', warnings }, { move_to_column: 'done' })).toEqual([
      ['Mover o card', 'não rodou (a execução não terminou bem)'], ['Card deixado em', 'DOING'],
    ])
  })

  it('does not invent a move for a run without the column', () => {
    expect(rows({ status: 'succeeded' }, { move_by_questions: { none: 'done' } })).toEqual([['Mover o card', 'não moveu']])
    expect(rows({ status: 'succeeded', card_column: null }, { move_to_column: 'done' })).toEqual([['Mover o card', 'movido para DONE']])
  })
})
