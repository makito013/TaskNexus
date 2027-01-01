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
