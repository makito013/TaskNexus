import { describe, expect, it } from 'vitest'
import { describeSaveRefusal } from './runErrors.js'

describe('the refusals of the time triggers, in words', () => {
  it.each([
    [{ code: 'schedule_invalid', field: 'trigger_config.weekdays' }, 'Marque pelo menos um dia.'],
    [{ code: 'schedule_invalid', field: 'trigger_config.columns' }, 'Confira as colunas do filtro.'],
    [{ code: 'schedule_invalid', field: 'trigger_config.every_minutes' }, 'O intervalo máximo é de 7 dias.'],
    [{ code: 'schedule_invalid', field: 'trigger_config' }, 'Complete a regra de horário.'],
    [{ code: 'schedule_time_invalid', field: 'trigger_config.date' }, 'Informe uma data e uma hora válidas.'],
    [{ code: 'schedule_time_invalid', field: 'trigger_config.at' }, 'Informe uma hora válida.'],
    [{ code: 'schedule_interval_too_short' }, 'O intervalo mínimo é de 10 minutos.'],
    [{ code: 'schedule_in_past' }, 'Esse instante já passou. Escolha uma data e hora no futuro.'],
    [{ code: 'timezone_invalid' }, 'Esse fuso não existe. Use o formato Região/Cidade, como America/Sao_Paulo.'],
    [{ code: 'on_finish_requires_card' }, 'Sem card, não dá para mover o card.'],
  ])('%j says "%s"', (error, message) => {
    expect(describeSaveRefusal(error).message).toBe(message)
  })

  it('tzdata_missing tells to install the package and restart', () => {
    expect(describeSaveRefusal({ code: 'tzdata_missing' }).message).toMatch(/tzdata\). Instale o pacote no servidor e reinicie\./)
  })

  it('carries the code and the field so the editor can put the text on the control', () => {
    expect(describeSaveRefusal({ code: 'schedule_in_past', field: 'trigger_config.date' })).toMatchObject({ code: 'schedule_in_past', field: 'trigger_config.date' })
  })

  it('an unknown code of a newer server uses the detail of the server, then a plain sentence, never the code', () => {
    expect(describeSaveRefusal({ code: 'brand_new', detail: 'Algo novo.' }).message).toBe('Algo novo.')
    expect(describeSaveRefusal({ code: 'brand_new' }).message).toBe('Não consegui salvar. Nada foi alterado.')
    expect(describeSaveRefusal(null).message).toBe('Não consegui salvar. Nada foi alterado.')
  })
})
