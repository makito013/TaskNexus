import { describe, it, expect } from 'vitest'
import { QUEUE_LIMIT, interruptLabel, queueDiscardedText, queueMeta, queueSupportLine } from './chatLabels.js'

describe('the texts of the queue', () => {
  it('the limit is the one the server enforces', () => {
    expect(QUEUE_LIMIT).toBe(10)
  })

  it('"Interromper" names what the click discards', () => {
    expect(interruptLabel()).toBe('Interromper turno')
    expect(interruptLabel({ queueCount: 1 })).toBe('Interromper turno e descartar 1 mensagem da fila')
    expect(interruptLabel({ queueCount: 2 })).toBe('Interromper turno e descartar 2 mensagens da fila')
    expect(interruptLabel({ interrupting: true, queueCount: 2 })).toBe('Interrompendo turno')
  })

  it('the meta of a bubble says its place or its fate', () => {
    expect(queueMeta({ status: 'queued' }, 2)).toBe('Você · Na fila (2ª)')
    expect(queueMeta({ status: 'queued' }, null)).toBe('Você · Na fila')
    expect(queueMeta({ status: 'discarded', discardReason: 'interrupted' })).toBe('Você · Descartada ao interromper')
    expect(queueMeta({ status: 'discarded', discardReason: 'closed' })).toBe('Você · Descartada: o chat foi encerrado')
    expect(queueMeta({ status: 'discarded', discardReason: 'dispatch_failed' })).toBe('Você · Não foi possível enviar')
    expect(queueMeta({ status: 'sent' })).toBeNull()
  })

  it('one system line per discard event, singular and plural, one text per reason', () => {
    expect(queueDiscardedText({ reason: 'interrupted', count: 1 })).toBe('Turno interrompido. 1 mensagem da fila foi descartada.')
    expect(queueDiscardedText({ reason: 'interrupted', count: 3 })).toBe('Turno interrompido. 3 mensagens da fila foram descartadas.')
    expect(queueDiscardedText({ reason: 'closed', count: 1 })).toBe('O chat foi encerrado. 1 mensagem da fila foi descartada.')
    expect(queueDiscardedText({ reason: 'closed', count: 2 })).toBe('O chat foi encerrado. 2 mensagens da fila foram descartadas.')
    expect(queueDiscardedText({ reason: 'dispatch_failed', count: 1 })).toBe('Não foi possível enviar. 1 mensagem da fila foi descartada.')
    expect(queueDiscardedText({ reason: 'dispatch_failed', count: 2 })).toBe('Não foi possível enviar. 2 mensagens da fila foram descartadas.')
  })

  it('the support line is the one of the design for each size of the queue', () => {
    expect(queueSupportLine({})).toMatch(/^Sua mensagem fica na fila/)
    expect(queueSupportLine({ queueCount: 7 })).toMatch(/^7 mensagens na fila, enviadas uma por vez/)
    expect(queueSupportLine({ queueCount: 8 })).toMatch(/^8 de 10 mensagens na fila\./)
    expect(queueSupportLine({ queueCount: 10 })).toMatch(/^10 de 10 mensagens na fila\./)
  })
})
