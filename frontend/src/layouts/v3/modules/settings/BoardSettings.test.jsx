import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import SettingsScreen from './SettingsScreen.jsx'

installDialogElementStub()

const KB = 1024
const FEITO = { slug: 'feito', label: 'Feito' }
const usageOf = (extra = {}) => ({
  as_of: 1000.5, done_column: FEITO, total: { files: 260, bytes: 7 * KB * KB }, deletable: { files: 8, bytes: 180 * KB }, ...extra,
})
const purged = (extra = {}) => ({ deleted_files: 8, freed_bytes: 180 * KB, failed_files: 0, skipped_files: 0, ...extra })
const refusal = (code, extra = {}) => Object.assign(new Error('refused'), { code, files: null, bytes: null, ...extra })
const EXPIRED = refusal('confirmation_required', { files: 5, bytes: 120 * KB })

function deferred() {
  let resolve
  let reject
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve
    reject = onReject
  })
  return { promise, resolve, reject }
}
const settle = (action = () => {}) => act(async () => { action() })

const boardAt = (search) => <SettingsScreen search={search} theme="light" navigate={() => {}} />
const openBoard = async () => {
  const view = render(boardAt('?section=board'))
  await settle()
  return { ...view, leave: () => view.rerender(boardAt('')), comeBack: () => view.rerender(boardAt('?section=board')) }
}

const panel = () => screen.getByRole('region', { name: 'Board' })
const field = () => screen.getByLabelText('Guardar arquivos por quantos dias')
const saveButton = () => document.getElementById('v3-settings-board-save')
const purgeButton = () => document.getElementById('v3-settings-board-purge')
const dialog = () => screen.queryByRole('alertdialog')
const inDialog = (name) => within(dialog()).getByRole('button', { name })
const result = () => within(panel()).getByRole('status').textContent
const alertText = () => screen.queryByRole('alert')?.textContent ?? null
const isOff = (button) => button.getAttribute('aria-disabled') === 'true'
const reasonsOf = (node) => node.getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id)?.textContent)
const numbers = () => [...panel().querySelectorAll('dd')].map((node) => [...node.children].map((part) => part.textContent))
const type = (value) => fireEvent.change(field(), { target: { value } })
const click = (button) => settle(() => fireEvent.click(button))
const typeAndSave = async (value) => {
  type(value)
  await click(saveButton())
}
const openPurgeDialog = () => click(purgeButton())

beforeEach(() => {
  vi.spyOn(api, 'fetchBoardSettings').mockResolvedValue({ done_files_retention_days: 0 })
  vi.spyOn(api, 'fetchBoardFilesUsage').mockResolvedValue(usageOf())
  vi.spyOn(api, 'updateBoardSettings').mockImplementation(async (days) => ({ done_files_retention_days: days }))
  vi.spyOn(api, 'purgeBoardFiles').mockResolvedValue(purged())
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetDialogElementStubState()
})

describe('what the panel shows', () => {
  it('has the period, the two sizes and the button', async () => {
    api.fetchBoardSettings.mockResolvedValue({ done_files_retention_days: 30 })
    await openBoard()
    expect(field().value).toBe('30')
    expect(numbers()).toEqual([['7,0 MB', '260 arquivos'], ['180 KB', '8 arquivos']])
    expect(isOff(purgeButton())).toBe(false)
    expect(isOff(saveButton())).toBe(true)
    expect(panel().textContent).toContain('na coluna Feito.')
    expect(reasonsOf(field()).join(' ')).toContain('Planos e documentos anexados por agentes também são apagados.')
    expect(alertText()).toBeNull()
  })

  it('never shows a provisional zero while it loads', async () => {
    api.fetchBoardSettings.mockReturnValue(new Promise(() => {}))
    api.fetchBoardFilesUsage.mockReturnValue(new Promise(() => {}))
    await openBoard()
    expect(numbers()).toEqual([])
    expect(field().value).toBe('')
    expect(field().disabled).toBe(true)
    expect(isOff(saveButton())).toBe(true)
    expect(isOff(purgeButton())).toBe(true)
    expect(reasonsOf(purgeButton())).toContain('Calculando o espaço…')
  })

  it('without the usage it shows "?", keeps the period editable and tries again', async () => {
    api.fetchBoardFilesUsage.mockRejectedValueOnce(new Error('offline'))
    await openBoard()
    expect(alertText()).toBe('Não foi possível calcular o espaço.')
    expect(numbers()).toEqual([['?', 'não calculado'], ['?', 'não calculado']])
    expect(isOff(purgeButton())).toBe(true)
    expect(field().disabled).toBe(false)

    await click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(numbers()[1]).toEqual(['180 KB', '8 arquivos'])
    expect(alertText()).toBeNull()
    expect(api.fetchBoardSettings).toHaveBeenCalledTimes(1)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('without the period the field is empty and disabled, and it tries again', async () => {
    api.fetchBoardSettings.mockRejectedValueOnce(new Error('offline'))
    await openBoard()
    expect(alertText()).toBe('Não foi possível carregar o prazo.')
    expect(field().value).toBe('')
    expect(field().disabled).toBe(true)
    await click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(field().value).toBe('0')
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(1)
  })

  it('without a done column it shows the total, "?" and the notice, and erases nothing', async () => {
    api.fetchBoardFilesUsage.mockResolvedValue(usageOf({ done_column: null, deletable: null }))
    await openBoard()
    expect(numbers()).toEqual([['7,0 MB', '260 arquivos'], ['?', 'não calculado']])
    expect(reasonsOf(purgeButton())).toContain('Nenhuma coluna do board está marcada como concluída. Nada é apagado enquanto isso.')
    expect(panel().textContent).toContain('na coluna concluída.')
    await click(purgeButton())
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(1)
    expect(dialog()).toBeNull()
  })

  it('with nothing to free the button is unavailable and says why', async () => {
    api.fetchBoardFilesUsage.mockResolvedValue(usageOf({ total: { files: 0, bytes: 0 }, deletable: { files: 0, bytes: 0 } }))
    await openBoard()
    expect(numbers()).toEqual([['0 B', '0 arquivos'], ['0 B', '0 arquivos']])
    expect(screen.getByText('Nenhum card tem arquivos.')).toBeTruthy()
    expect(isOff(purgeButton())).toBe(true)
    expect(reasonsOf(purgeButton())).toContain('Não há arquivos para liberar agora.')
    await click(purgeButton())
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(1)
  })
})

describe('saving the period', () => {
  it.each([
    ['', 'Informe um número de dias. Use 0 para nunca apagar.'],
    ['   ', 'Informe um número de dias. Use 0 para nunca apagar.'],
    ['-1', 'Use um número inteiro de 0 a 3650.'],
    ['1,5', 'Use um número inteiro de 0 a 3650.'],
    ['1e2', 'Use um número inteiro de 0 a 3650.'],
    ['3651', 'Use um número inteiro de 0 a 3650.'],
  ])('refuses "%s" and sends nothing', async (value, message) => {
    await openBoard()
    await typeAndSave(value)
    expect(api.updateBoardSettings).not.toHaveBeenCalled()
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(reasonsOf(field())).toContain(message)
    expect(document.activeElement).toBe(field())
    type('30')
    expect(field().getAttribute('aria-invalid')).toBeNull()
    expect(screen.queryByText(message)).toBeNull()
  })

  it.each([
    ['30', 'Prazo salvo: 30 dias.'],
    ['1', 'Prazo salvo: 1 dia.'],
    ['3650', 'Prazo salvo: 3650 dias.'],
  ])('saves %s when nothing is expired', async (value, message) => {
    await openBoard()
    await typeAndSave(value)
    expect(api.updateBoardSettings.mock.calls).toEqual([[Number(value), { confirmExpired: false }]])
    expect(result()).toBe(message)
    expect(dialog()).toBeNull()
    expect(isOff(saveButton())).toBe(true)
    type('60')
    expect(result()).toBe('')
  })

  it('saves 0, which turns the cleaning off', async () => {
    api.fetchBoardSettings.mockResolvedValue({ done_files_retention_days: 30 })
    await openBoard()
    await typeAndSave('0')
    expect(result()).toBe('Prazo salvo: os arquivos não serão apagados automaticamente.')
  })

  it('does nothing with the saved value, on Enter nor on leaving the field', async () => {
    await openBoard()
    await settle(() => fireEvent.submit(field().form))
    type('30')
    fireEvent.blur(field())
    await settle()
    expect(api.updateBoardSettings).not.toHaveBeenCalled()
  })

  it('leaves the validation of the field to the panel, not to the browser', async () => {
    await openBoard()
    expect(field().form.noValidate).toBe(true)
  })

  it('asks when files are already expired, and confirming saves', async () => {
    api.updateBoardSettings.mockRejectedValueOnce(EXPIRED)
    await openBoard()
    await typeAndSave('30')
    expect(within(dialog()).getByRole('heading').textContent).toBe('Salvar prazo de 30 dias?')
    expect(dialog().textContent).toContain('5 arquivos (120 KB) já passaram desse prazo. Eles serão apagados na próxima limpeza automática. Não dá para desfazer.')
    expect(document.activeElement).toBe(inDialog('Cancelar'))

    await click(inDialog('Salvar prazo'))
    expect(api.updateBoardSettings.mock.calls).toEqual([[30, { confirmExpired: false }], [30, { confirmExpired: true }]])
    expect(dialog()).toBeNull()
    expect(result()).toBe('Prazo salvo: 30 dias.')
    expect(document.activeElement).toBe(saveButton())
  })

  it('speaks of one file and one day in the singular', async () => {
    api.updateBoardSettings.mockRejectedValueOnce(refusal('confirmation_required', { files: 1, bytes: 10 }))
    await openBoard()
    await typeAndSave('1')
    expect(within(dialog()).getByRole('heading').textContent).toBe('Salvar prazo de 1 dia?')
    expect(dialog().textContent).toContain('1 arquivo (10 B) já passou desse prazo. Ele será apagado na próxima limpeza automática.')
  })

  it.each([
    ['Cancelar', () => fireEvent.click(inDialog('Cancelar'))],
    ['Fechar', () => fireEvent.click(inDialog('Fechar'))],
    ['Escape', () => fireEvent.keyDown(dialog(), { key: 'Escape' })],
  ])('%s saves nothing and puts the previous value back', async (_name, cancel) => {
    api.fetchBoardSettings.mockResolvedValue({ done_files_retention_days: 60 })
    api.updateBoardSettings.mockRejectedValueOnce(EXPIRED)
    await openBoard()
    await typeAndSave('30')
    await settle(cancel)
    expect(dialog()).toBeNull()
    expect(field().value).toBe('60')
    expect(api.updateBoardSettings).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['done_column_missing', 'Nenhuma coluna do board está marcada como concluída. O prazo não foi salvo.'],
    [null, 'Não foi possível salvar. O prazo anterior continua valendo.'],
  ])('a refusal (%s) keeps what was typed and says it was not saved', async (code, message) => {
    api.updateBoardSettings.mockRejectedValue(refusal(code))
    await openBoard()
    await typeAndSave('30')
    expect(alertText()).toBe(message)
    expect(field().value).toBe('30')
    expect(isOff(saveButton())).toBe(false)
  })

  it('a failure after the confirmation closes the dialog and shows in the panel', async () => {
    api.updateBoardSettings.mockRejectedValueOnce(EXPIRED).mockRejectedValueOnce(new Error('offline'))
    await openBoard()
    await typeAndSave('30')
    await click(inDialog('Salvar prazo'))
    expect(dialog()).toBeNull()
    expect(alertText()).toBe('Não foi possível salvar. O prazo anterior continua valendo.')
    expect(field().value).toBe('30')
  })

  it('sends one request for two quick clicks, and nothing can be erased meanwhile', async () => {
    const answer = deferred()
    api.updateBoardSettings.mockReturnValue(answer.promise)
    await openBoard()
    type('30')
    await settle(() => {
      saveButton().click()
      saveButton().click()
    })
    expect(api.updateBoardSettings).toHaveBeenCalledTimes(1)
    expect(saveButton().textContent).toBe('Conferindo…')
    await click(purgeButton())
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(1)
    await settle(() => answer.resolve({ done_files_retention_days: 30 }))
    expect(saveButton().textContent).toBe('Salvar')
  })
})

describe('erasing now', () => {
  it('checks again at the click, shows the fresh numbers and purges with their as_of', async () => {
    await openBoard()
    api.fetchBoardFilesUsage.mockResolvedValueOnce(usageOf({ as_of: 2000.25, deletable: { files: 9, bytes: 200 * KB } }))
    await openPurgeDialog()
    expect(dialog().textContent).toContain('9 arquivos (200 KB) serão apagados para sempre. Não dá para desfazer.')
    expect(dialog().textContent).toContain('liberáveis da coluna Feito, em todas as pastas, apagados sem esperar o prazo, inclusive planos e documentos anexados por agentes.')
    expect(document.activeElement).toBe(inDialog('Cancelar'))
    expect(reasonsOf(inDialog('Cancelar')).join('')).toContain('Não dá para desfazer.')

    api.fetchBoardFilesUsage.mockResolvedValue(usageOf({ total: { files: 251, bytes: 6 * KB * KB }, deletable: { files: 0, bytes: 0 } }))
    api.purgeBoardFiles.mockResolvedValue(purged({ deleted_files: 9, freed_bytes: 200 * KB }))
    await click(inDialog('Excluir 9 arquivos'))
    expect(api.purgeBoardFiles.mock.calls).toEqual([[2000.25]])
    expect(dialog()).toBeNull()
    expect(result()).toBe('9 arquivos apagados. 200 KB liberados.')
    expect(numbers()).toEqual([['6,0 MB', '251 arquivos'], ['0 B', '0 arquivos']])
    expect(document.activeElement).toBe(purgeButton())
  })

  it('cancelling erases nothing', async () => {
    await openBoard()
    await openPurgeDialog()
    await click(inDialog('Cancelar'))
    expect(dialog()).toBeNull()
    expect(api.purgeBoardFiles).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(purgeButton())
  })

  it('opens no dialog when the check fails', async () => {
    await openBoard()
    api.fetchBoardFilesUsage.mockRejectedValueOnce(new Error('offline'))
    await openPurgeDialog()
    expect(dialog()).toBeNull()
    expect(alertText()).toBe('Não foi possível conferir o que seria apagado. Nada foi excluído.')
    expect(isOff(purgeButton())).toBe(false)
  })

  it('opens no dialog when the check finds nothing, and says so once', async () => {
    await openBoard()
    api.fetchBoardFilesUsage.mockResolvedValueOnce(usageOf({ deletable: { files: 0, bytes: 0 } }))
    await openPurgeDialog()
    expect(dialog()).toBeNull()
    expect(result()).toBe('Não há arquivos para liberar agora.')
    expect(screen.getAllByText('Não há arquivos para liberar agora.')).toHaveLength(1)
    expect(reasonsOf(purgeButton())).toContain('Não há arquivos para liberar agora.')
    expect(numbers()[1]).toEqual(['0 B', '0 arquivos'])
  })

  it('opens no dialog when the done column lost its mark meanwhile', async () => {
    await openBoard()
    api.fetchBoardFilesUsage.mockResolvedValueOnce(usageOf({ done_column: null, deletable: null }))
    await openPurgeDialog()
    expect(dialog()).toBeNull()
    expect(screen.getAllByText('Nenhuma coluna do board está marcada como concluída. Nada é apagado enquanto isso.')).toHaveLength(1)
  })

  it('checks once and purges once for quick double clicks, and nothing closes the dialog meanwhile', async () => {
    const answer = deferred()
    api.purgeBoardFiles.mockReturnValue(answer.promise)
    await openBoard()
    await settle(() => {
      purgeButton().click()
      purgeButton().click()
    })
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(2)
    const confirm = inDialog('Excluir 8 arquivos')
    await settle(() => {
      confirm.click()
      confirm.click()
    })
    expect(confirm.textContent).toBe('Excluindo…')
    expect(confirm.getAttribute('aria-busy')).toBe('true')
    await click(inDialog('Cancelar'))
    await click(inDialog('Fechar'))
    await settle(() => fireEvent.keyDown(dialog(), { key: 'Escape' }))
    expect(dialog()).toBeTruthy()
    await settle(() => answer.resolve(purged()))
    expect(dialog()).toBeNull()
    expect(api.purgeBoardFiles).toHaveBeenCalledTimes(1)
  })

  it('when the browser closes the dialog meanwhile, the purge goes on and is not repeated', async () => {
    const answer = deferred()
    api.purgeBoardFiles.mockReturnValue(answer.promise)
    await openBoard()
    await openPurgeDialog()
    await click(inDialog('Excluir 8 arquivos'))
    await settle(() => document.querySelector('dialog').close())
    expect(isOff(purgeButton())).toBe(true)
    await click(purgeButton())
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(2)
    await settle(() => answer.resolve(purged()))
    expect(result()).toBe('8 arquivos apagados. 180 KB liberados.')
    expect(isOff(purgeButton())).toBe(false)
    expect(api.purgeBoardFiles).toHaveBeenCalledTimes(1)
    expect(document.querySelector('dialog')).toBeNull()
  })

  it.each([
    [purged({ deleted_files: 1, freed_bytes: 10 }), 'status', '1 arquivo apagado. 10 B liberados.'],
    [purged({ deleted_files: 6, freed_bytes: 140 * KB, failed_files: 2 }), 'alert', '6 arquivos apagados (140 KB). 2 não puderam ser apagados. Tente de novo.'],
    [purged({ deleted_files: 1, freed_bytes: 10, failed_files: 1 }), 'alert', '1 arquivo apagado (10 B). 1 não pôde ser apagado. Tente de novo.'],
    [purged({ deleted_files: 0, freed_bytes: 0, skipped_files: 8 }), 'alert', 'Nenhum arquivo foi apagado: os cards mudaram antes da confirmação.'],
  ])('reports what the server says it did (%#)', async (answer, role, message) => {
    api.purgeBoardFiles.mockResolvedValue(answer)
    await openBoard()
    await openPurgeDialog()
    await click(inDialog('Excluir 8 arquivos'))
    expect(within(panel()).getByRole(role).textContent).toBe(message)
    expect(isOff(purgeButton())).toBe(false)
  })

  it.each([
    ['unsafe_instance', 'Esta instância de teste usa as pastas de arquivos reais. A exclusão está bloqueada.'],
    ['done_column_missing', 'Nenhuma coluna do board está marcada como concluída. Nada é apagado enquanto isso.'],
    [null, 'Não foi possível confirmar a exclusão. Confira os números e tente de novo.'],
  ])('a failure (%s) closes the dialog, reads the numbers again and shows in the panel', async (code, message) => {
    api.purgeBoardFiles.mockRejectedValue(refusal(code))
    await openBoard()
    await openPurgeDialog()
    await click(inDialog('Excluir 8 arquivos'))
    expect(dialog()).toBeNull()
    expect(alertText()).toBe(message)
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(3)
  })

  it('shows "?" instead of the old numbers when they cannot be read after the purge', async () => {
    await openBoard()
    await openPurgeDialog()
    api.fetchBoardFilesUsage.mockRejectedValue(new Error('offline'))
    await click(inDialog('Excluir 8 arquivos'))
    expect(result()).toBe('8 arquivos apagados. 180 KB liberados.')
    expect(numbers()[1]).toEqual(['?', 'não calculado'])
    expect(alertText()).toBe('Não foi possível calcular o espaço.')
  })
})

describe('leaving the category', () => {
  it('forgets what was typed and reads everything again on the way back', async () => {
    const view = await openBoard()
    type('30')
    view.leave()
    view.comeBack()
    await settle()
    expect(field().value).toBe('0')
    expect(api.updateBoardSettings).not.toHaveBeenCalled()
    expect(api.fetchBoardSettings).toHaveBeenCalledTimes(2)
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(2)
  })

  it('during the check, no dialog opens, there nor on the way back', async () => {
    const answer = deferred()
    const view = await openBoard()
    api.fetchBoardFilesUsage.mockReturnValueOnce(answer.promise)
    await openPurgeDialog()
    view.leave()
    await settle(() => answer.resolve(usageOf()))
    expect(dialog()).toBeNull()
    view.comeBack()
    await settle()
    expect(dialog()).toBeNull()
    expect(api.purgeBoardFiles).not.toHaveBeenCalled()
  })

  it('while the period is checked, the refusal opens no dialog', async () => {
    const answer = deferred()
    api.updateBoardSettings.mockReturnValue(answer.promise)
    const view = await openBoard()
    await typeAndSave('30')
    view.leave()
    await settle(() => answer.reject(EXPIRED))
    view.comeBack()
    await settle()
    expect(dialog()).toBeNull()
    expect(api.updateBoardSettings).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['purge', openPurgeDialog],
    ['save', () => typeAndSave('30')],
  ])('with the %s dialog open it counts as cancelling, and the focus goes to the menu', async (_kind, openDialog) => {
    api.updateBoardSettings.mockRejectedValue(EXPIRED)
    const view = await openBoard()
    await openDialog()
    expect(dialog()).toBeTruthy()
    const saves = api.updateBoardSettings.mock.calls.length
    view.leave()
    await settle()
    expect(document.querySelector('dialog')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Geral' }))
    expect(api.purgeBoardFiles).not.toHaveBeenCalled()
    expect(api.updateBoardSettings).toHaveBeenCalledTimes(saves)
    view.comeBack()
    await settle()
    expect(dialog()).toBeNull()
  })

  it('during the purge, the late answer is ignored and nothing is repeated', async () => {
    const answer = deferred()
    api.purgeBoardFiles.mockReturnValue(answer.promise)
    const view = await openBoard()
    await openPurgeDialog()
    await click(inDialog('Excluir 8 arquivos'))
    view.leave()
    view.comeBack()
    await settle()
    const reads = api.fetchBoardFilesUsage.mock.calls.length
    await settle(() => answer.resolve(purged()))
    expect(result()).toBe('')
    expect(dialog()).toBeNull()
    expect(api.purgeBoardFiles).toHaveBeenCalledTimes(1)
    expect(api.fetchBoardFilesUsage).toHaveBeenCalledTimes(reads)
  })
})
