import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { gridListOf, gridOf, gridWritten } from '../../../../test/monitorGridFixtures.js'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { ACTIVE_GRIDS_KEY, readActiveGrid, resetMonitorPrefsMemoryForTests, writeActiveGrid } from './monitorPrefs.js'

// QA of F4.4: the screen with the real hook and the real components, monitorApi spied (never a real fetch). Each case is a
// line of the table 06-tl.md 0.6, a rule of C138/C147, or a hole the Dev tests leave.

installDialogElementStub()

vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`painel ${title}`} /> }))
vi.mock('./TerminalPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`painel ${title}`}><button type="button">foco {title}</button></article> }))

const matchesAt = (query, width) => (query === PHONE_QUERY && width <= 767) || (query === DESKTOP_QUERY && width >= 1280)
function viewport(width) {
  vi.stubGlobal('matchMedia', (query) => ({ matches: matchesAt(query, width), addEventListener() {}, removeEventListener() {} }))
}

const chatRow = (id, title) => ({ kind: 'run', id, title, status: 'running', origin: 'automation', agent_kind: 'claude', panel: 'chat', refs: { run_id: id, chat_session_key: `k${id}` }, started_at: 5 })
const termRow = (id, title) => ({ kind: 'run', id, title, status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: id, attempt_id: `a${id}` }, started_at: 10 })
const ROWS = [termRow('r1', 'Deploy'), chatRow('r2', 'Revisar'), chatRow('r3', 'Outro')]
const t1 = { kind: 'terminal', ref: { run_id: 'r1' } }
const c2 = { kind: 'chat', ref: { run_id: 'r2' } }

const refusal = (status, code, body = {}) => Object.assign(new Error(code), { status, code, field: null, body: { code, ...body } })
const grade = (id, name, position, panels = [], revision = 1) => gridOf(panels, { id, name, position, revision })
const A = () => grade('automations', 'Grade 1', 0, [t1], 2)
const B = () => grade('g_b', 'Grade 2', 1, [c2], 1)
const status = () => screen.getByRole('status').textContent.replace(/\u200b/g, '')

let now
beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  now = 5_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  viewport(1440)
  vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: ROWS })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function open(...lists) {
  const fetchGrids = vi.spyOn(monitorApi, 'fetchGrids')
  lists.forEach((list, index) => (index === lists.length - 1 ? fetchGrids.mockResolvedValue(list) : fetchGrids.mockResolvedValueOnce(list)))
  const view = render(<MonitorScreen source="automations" navigate={vi.fn()} />)
  await screen.findByRole('tablist', { name: 'Grades salvas' })
  await screen.findByText('Deploy')
  return { fetchGrids, ...view }
}
const comeBack = async () => {
  now += 2100
  await act(async () => { window.dispatchEvent(new Event('focus')) })
}

describe('F4.4 QA: table 0.6, one line per code, through the real screen', () => {
  it('too_many_layouts: "+" at the cap is aria-disabled, asks nothing, speaks the sentence and keeps the focus', async () => {
    const eight = Array.from({ length: 8 }, (_, index) => grade(index === 0 ? 'automations' : `g${index}`, `G${index + 1}`, index))
    const create = vi.spyOn(monitorApi, 'createGrid')
    await open(gridListOf(...eight))
    const add = screen.getByRole('button', { name: 'Nova grade' })
    add.focus()
    expect(add.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(add)
    expect(create).not.toHaveBeenCalled()
    expect(status()).toBe('Limite de 8 grades. Exclua uma para criar outra.')
    expect(document.activeElement).toBe(add)
    expect(document.getElementById(add.getAttribute('aria-describedby')).textContent).toBe('Limite de 8 grades. Exclua uma para criar outra.')
  })

  it('too_many_layouts from the server (the list was stale) speaks the same sentence', async () => {
    vi.spyOn(monitorApi, 'createGrid').mockRejectedValue(refusal(422, 'too_many_layouts'))
    await open(gridListOf(A(), B()))
    fireEvent.click(screen.getByRole('button', { name: 'Nova grade' }))
    await waitFor(() => expect(status()).toBe('Limite de 8 grades. Exclua uma para criar outra.'))
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('layout_name_invalid: empty, 25 and a server refusal each show their own text in the dialog and keep it open', async () => {
    const rename = vi.spyOn(monitorApi, 'renameGrid').mockRejectedValue(refusal(422, 'layout_name_invalid'))
    await open(gridListOf(A(), B()))
    fireEvent.click(screen.getByRole('button', { name: 'Renomear a grade “Grade 1”' }))
    const field = screen.getByLabelText('Nome da grade')
    fireEvent.change(field, { target: { value: '   ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    expect(screen.getByText('Digite um nome para a grade.')).toBeTruthy()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(field, { target: { value: 'x'.repeat(25) } })
    expect(screen.getByText('Use até 24 caracteres. Este tem 25.')).toBeTruthy()
    expect(rename).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: 'Novo nome' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await screen.findByText('Use um nome de 1 a 24 caracteres, sem caracteres invisíveis.')
    expect(rename).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(field)
  })

  it('layout_not_found on a pin: re-reads, lands on the neighbour with the notice, speaks it and never writes elsewhere', async () => {
    const pin = vi.spyOn(monitorApi, 'pinGrid').mockRejectedValue(refusal(404, 'layout_not_found'))
    const create = vi.spyOn(monitorApi, 'createGrid')
    await open(gridListOf(A(), B()), gridListOf(grade('g_b', 'Grade 2', 0, [c2], 1)))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Outro' }))
    fireEvent.click(screen.getByRole('button', { name: /^Fixar/ }))
    await screen.findByText('Esta grade foi excluída em outro aparelho. Você está agora em “Grade 2”.')
    expect(status()).toBe('Esta grade foi excluída em outro aparelho.')
    expect(pin).toHaveBeenCalledTimes(1)
    expect(create).not.toHaveBeenCalled()
    expect(screen.getByRole('tab', { name: /^Grade 2/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
    expect(screen.queryByRole('article', { name: 'painel Deploy' })).toBeNull()
  })

  it('layout_not_found when the focus was inside the deleted grid: the focus goes to the tab of the neighbour', async () => {
    vi.spyOn(monitorApi, 'pinGrid').mockRejectedValue(refusal(404, 'layout_not_found'))
    await open(gridListOf(A(), B()), gridListOf(grade('g_b', 'Grade 2', 0, [c2], 1)))
    const inside = await screen.findByRole('button', { name: 'foco Deploy' })
    inside.focus()
    expect(document.activeElement).toBe(inside)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Outro' }))
    fireEvent.click(screen.getByRole('button', { name: /^Fixar/ }))
    await screen.findByText(/excluída em outro aparelho/)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: /^Grade 2/ })))
  })

  it('layout_conflict on DELETE: keeps the grade, shows the current layout of the body, speaks it and keeps the focus on "Excluir"', async () => {
    const current = grade('automations', 'Grade 1', 0, [t1, c2], 3)
    const remove = vi.spyOn(monitorApi, 'deleteGrid').mockRejectedValue(refusal(409, 'layout_conflict', { layout: current }))
    await open(gridListOf(A(), B()))
    const button = screen.getByRole('button', { name: 'Excluir a grade “Grade 1”' })
    button.focus()
    fireEvent.click(button)
    await screen.findByText('Esta grade mudou em outro aparelho. Confira antes de excluir.')
    expect(status()).toBe('Esta grade mudou em outro aparelho. Confira antes de excluir.')
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('automations', 2)
    expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
    expect(screen.getAllByRole('tab')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
    expect(document.activeElement).toBe(button)
  })

  it('last_layout from a stale list: the sentence in place, nothing spoken, the grade kept', async () => {
    vi.spyOn(monitorApi, 'deleteGrid').mockRejectedValue(refusal(409, 'last_layout'))
    await open(gridListOf(A(), B()))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir a grade “Grade 1”' }))
    await screen.findByText('A última grade não pode ser excluída.')
    expect(status()).toBe('')
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('a network failure on a pin: the one alert, "Tentar de novo" only re-reads and never writes again', async () => {
    const pin = vi.spyOn(monitorApi, 'pinGrid').mockRejectedValue(new TypeError('Failed to fetch'))
    const { fetchGrids } = await open(gridListOf(A(), B()))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Outro' }))
    fireEvent.click(screen.getByRole('button', { name: /^Fixar/ }))
    await screen.findByText('Não consegui salvar a grade. Tente de novo.')
    expect(screen.getAllByRole('alert').filter((node) => node.textContent.includes('Não consegui salvar'))).toHaveLength(1)
    const reads = fetchGrids.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(fetchGrids.mock.calls.length).toBe(reads + 1))
    expect(pin).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Não consegui salvar a grade. Tente de novo.')).toBeNull()
  })

  it('undo refused by the cap: the strip stays with its reason, it is spoken, the focus stays on "Desfazer", nothing is created', async () => {
    const seven = Array.from({ length: 7 }, (_, index) => grade(index === 0 ? 'automations' : `g${index}`, `G${index + 1}`, index, index === 0 ? [t1] : [], 2))
    const eight = Array.from({ length: 8 }, (_, index) => grade(index === 0 ? 'automations' : `g${index}`, `G${index + 1}`, index, [], 2))
    const gone = grade('g7', 'G8', 7, [c2], 2)
    vi.spyOn(monitorApi, 'deleteGrid').mockResolvedValue({ layout: gone, layouts: seven })
    const create = vi.spyOn(monitorApi, 'createGrid')
    await open(gridListOf(...eight), gridListOf(...eight))
    fireEvent.click(screen.getByRole('tab', { name: /^G8/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir a grade “G8”' }))
    await screen.findByText('Grade “G8” excluída.')
    expect(status()).toBe('Grade “G8” excluída. Há um botão Desfazer na barra de grades.')
    // another device fills the seat while the strip is open
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(...eight))
    await comeBack()
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(8))
    const undo = screen.getByRole('button', { name: 'Desfazer' })
    undo.focus()
    fireEvent.click(undo)
    await screen.findByText('Não deu para restaurar: já há 8 grades. Exclua uma e toque em Desfazer de novo.')
    expect(status()).toBe('Não deu para restaurar: já há 8 grades. Exclua uma e toque em Desfazer de novo.')
    expect(create).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeTruthy()
    expect(document.activeElement).toBe(undo)
  })
})

describe('F4.4 QA: another device (C147) and the queue (C138) through the real screen', () => {
  it('the first read and the first pin on the virtual default never speak; a rename elsewhere speaks once on the focus re-read', async () => {
    const virtual = gridOf([], { id: 'automations', name: 'Grade 1', revision: 0 })
    const pin = vi.spyOn(monitorApi, 'pinGrid').mockResolvedValue(gridWritten(gridOf([t1], { id: 'automations', name: 'Grade 1', revision: 1 })))
    await open(gridListOf(virtual))
    expect(screen.queryByRole('note')).toBeNull()
    expect(status()).toBe('')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Deploy' }))
    fireEvent.click(screen.getByRole('button', { name: /^Fixar/ }))
    await waitFor(() => expect(pin).toHaveBeenCalled())
    await screen.findByRole('article', { name: 'painel Deploy' })
    expect(screen.queryByRole('note')).toBeNull()
    expect(status()).toBe('“Deploy” fixado na grade “Grade 1”.')
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(gridOf([t1], { id: 'automations', name: 'Renomeada lá', revision: 2 })))
    await comeBack()
    await screen.findByText('Atualizada com mudanças de outro aparelho.')
    expect(status()).toBe('Grade atualizada com mudanças de outro aparelho.')
    // the same list again, long after: nothing new
    await comeBack()
    expect(screen.getAllByText('Atualizada com mudanças de outro aparelho.')).toHaveLength(1)
  })

  it('visibilitychange to visible re-reads only after 2 s; hidden never re-reads', async () => {
    const { fetchGrids } = await open(gridListOf(A(), B()))
    const base = fetchGrids.mock.calls.length
    now += 500
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(fetchGrids.mock.calls.length).toBe(base)
    now += 2000
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(fetchGrids.mock.calls.length).toBe(base)
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
    await waitFor(() => expect(fetchGrids.mock.calls.length).toBe(base + 1))
    delete document.visibilityState
  })

  it('a re-read asked while a pin is in flight waits for it and never brings back the older list', async () => {
    let release
    const pin = vi.spyOn(monitorApi, 'pinGrid').mockImplementation(() => new Promise((resolve) => { release = resolve }))
    const { fetchGrids } = await open(gridListOf(A(), B()))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Selecionar Outro' }))
    fireEvent.click(screen.getByRole('button', { name: /^Fixar/ }))
    await waitFor(() => expect(pin).toHaveBeenCalled())
    const reads = fetchGrids.mock.calls.length
    await comeBack()
    expect(fetchGrids.mock.calls.length).toBe(reads)
    const newest = grade('automations', 'Grade 1', 0, [t1, { kind: 'chat', ref: { run_id: 'r3' } }], 3)
    fetchGrids.mockResolvedValue(gridListOf(newest, B()))
    await act(async () => { release(gridWritten(newest, B())) })
    await screen.findByRole('article', { name: 'painel Outro' })
    await waitFor(() => expect(fetchGrids.mock.calls.length).toBe(reads + 1))
    expect(screen.getByRole('article', { name: 'painel Outro' })).toBeTruthy()
  })
})

describe('F4.4 QA: the name is text, only text', () => {
  const EVIL = '<img src=x onerror=alert(1)>'
  it('no <img> is born from a name in the tabs, the bar, the dialog, the notices or the undo strip; window.__xss stays undefined', async () => {
    const evilA = grade('automations', EVIL, 0, [t1], 2)
    const deleteBody = grade('g_b', EVIL, 1, [c2], 1)
    vi.spyOn(monitorApi, 'deleteGrid').mockResolvedValue({ layout: deleteBody, layouts: [evilA] })
    const { container } = await open(gridListOf(evilA, deleteBody))
    expect(document.querySelectorAll('img')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: `Renomear a grade “${EVIL}”` }))
    expect((screen.getByLabelText('Nome da grade')).value).toBe(EVIL)
    expect(document.querySelectorAll('img')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    fireEvent.click(screen.getAllByRole('tab')[1])
    fireEvent.click(screen.getByRole('button', { name: `Excluir a grade “${EVIL}”` }))
    await screen.findByText(`Grade “${EVIL}” excluída.`)
    expect(container.querySelectorAll('img, script, [onerror]')).toHaveLength(0)
    expect(document.querySelectorAll('img')).toHaveLength(0)
    expect(window.__xss).toBeUndefined()
  })
})

describe('F4.4 QA: a stored row with revision 0 (residue of a phase 3 server)', () => {
  const stored0 = () => grade('automations', 'Grade 1', 0, [t1], 0)

  it('a 409 on its DELETE keeps the grade, shows the notice and never loops or repeats the DELETE by itself', async () => {
    const remove = vi.spyOn(monitorApi, 'deleteGrid').mockRejectedValue(refusal(409, 'layout_conflict', { layout: stored0() }))
    const { fetchGrids } = await open(gridListOf(stored0(), B()))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir a grade “Grade 1”' }))
    await screen.findByText('Esta grade mudou em outro aparelho. Confira antes de excluir.')
    await comeBack()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(remove).toHaveBeenCalledTimes(1)
    expect(fetchGrids.mock.calls.length).toBeLessThan(5)
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('QA bug 1 fixed: the DELETE with revision 0 is accepted by the server, the grade goes away once and the undo strip shows', async () => {
    // The server takes revision 0 since the fix (compared with the stored one): it answers the deleted row and the rest.
    const left = grade('g_b', 'Grade 2', 0, [c2], 1)
    const remove = vi.spyOn(monitorApi, 'deleteGrid').mockResolvedValue({ layout: stored0(), layouts: [left] })
    await open(gridListOf(stored0(), B()), gridListOf(left))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir a grade “Grade 1”' }))
    await screen.findByText('Grade “Grade 1” excluída.')
    expect(remove).toHaveBeenCalledTimes(1)
    expect(remove).toHaveBeenCalledWith('automations', 0)
    expect(status()).toBe('Grade “Grade 1” excluída. Há um botão Desfazer na barra de grades.')
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeTruthy()
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(1)
    expect(tabs[0].getAttribute('aria-selected')).toBe('true')
    expect(tabs[0].textContent).toMatch(/^Grade 2/)
    expect(screen.queryByRole('article', { name: 'painel Deploy' })).toBeNull()
    expect(screen.getByRole('article', { name: 'painel Revisar' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('F4.4 QA: the keyboard', () => {
  it('arrows, Home and End only move the focus between tabs (selection and speech unchanged); the tab order has one stop in the bar', async () => {
    await open(gridListOf(A(), B(), grade('g_c', 'Grade 3', 2)))
    const [one, two, three] = screen.getAllByRole('tab')
    one.focus()
    fireEvent.keyDown(one, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(two)
    fireEvent.keyDown(two, { key: 'End' })
    expect(document.activeElement).toBe(three)
    fireEvent.keyDown(three, { key: 'Home' })
    expect(document.activeElement).toBe(one)
    expect(one.getAttribute('aria-selected')).toBe('true')
    expect(two.getAttribute('aria-selected')).toBe('false')
    expect(status()).toBe('')
    expect([one, two, three].map((tab) => tab.tabIndex)).toEqual([0, -1, -1])
  })

  it('the management buttons are plain buttons: aria-disabled ones stay focusable, a key on them changes nothing', async () => {
    await open(gridListOf(A(), B()))
    const left = screen.getByRole('button', { name: 'Mover “Grade 1” para a esquerda' })
    left.focus()
    expect(document.activeElement).toBe(left)
    fireEvent.keyDown(left, { key: 'ArrowRight' })
    fireEvent.keyDown(left, { key: 'Enter' })
    expect(document.activeElement).toBe(left)
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-selected'))).toEqual(['true', 'false'])
  })
})

describe('F4.4 QA: the preference of the device (0.4)', () => {
  it('keeps exactly 64 entries by the contract number, not by the constant: the 65th write evicts the oldest, a rewrite moves to the end', () => {
    for (let index = 0; index < 64; index += 1) writeActiveGrid(`project:p${index}`, `g_${index}`)
    expect(Object.keys(JSON.parse(window.localStorage.getItem(ACTIVE_GRIDS_KEY)))).toHaveLength(64)
    writeActiveGrid('project:p0', 'g_again')
    writeActiveGrid('project:extra', 'g_extra')
    const kept = Object.keys(JSON.parse(window.localStorage.getItem(ACTIVE_GRIDS_KEY)))
    expect(kept).toHaveLength(64)
    expect(kept).not.toContain('project:p1')
    expect(kept).toContain('project:p0')
    expect(readActiveGrid('project:p0')).toBe('g_again')
    expect(readActiveGrid('project:p1')).toBeNull()
  })
})

describe('F4.4 QA: the rename dialog stays tied to the grid it opened on (C26.4)', () => {
  it('does not write the typed name into another grid when the opened grid vanishes on a focus re-read', async () => {
    const fetchGrids = vi.spyOn(monitorApi, 'fetchGrids')
    fetchGrids.mockResolvedValueOnce(gridListOf(A(), B()))
    fetchGrids.mockResolvedValue(gridListOf({ ...B(), position: 0 }))
    const renameGrid = vi.spyOn(monitorApi, 'renameGrid').mockImplementation(async (id, name) => gridWritten({ ...B(), position: 0, name, revision: 2 }))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('tablist', { name: 'Grades salvas' })
    await screen.findByText('Revisar')
    fireEvent.click(screen.getByRole('button', { name: 'Renomear a grade “Grade 1”' }))
    fireEvent.change(screen.getByLabelText('Nome da grade'), { target: { value: 'Nome para A' } })
    now += 2100
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByLabelText('Nome da grade')).toBeNull())
    expect(screen.queryByRole('button', { name: 'Salvar' })).toBeNull()
    expect(renameGrid).not.toHaveBeenCalled()
    expect(screen.getByRole('tab').textContent).toContain('Grade 2')
    expect(screen.getByRole('tab').textContent).not.toContain('Nome para A')
  })

  // Revisor of F4.4 (round 2): the active grid changes while the dialog is open, and A still exists.
  it('saves into the grid it opened on when the active grid changes to another one meanwhile', async () => {
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(A(), B()))
    const renameGrid = vi.spyOn(monitorApi, 'renameGrid').mockImplementation(async (id, name) => gridWritten({ ...A(), name, revision: 3 }, B()))
    render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await screen.findByRole('tablist', { name: 'Grades salvas' })
    await screen.findByText('Deploy')
    fireEvent.click(screen.getByRole('button', { name: 'Renomear a grade “Grade 1”' }))
    fireEvent.change(screen.getByLabelText('Nome da grade'), { target: { value: 'Para A' } })
    fireEvent.click(screen.getByRole('tab', { name: /^Grade 2/ }))
    await waitFor(() => expect(screen.getByRole('tab', { name: /^Grade 2/ }).getAttribute('aria-selected')).toBe('true'))
    expect(screen.getByLabelText('Nome da grade').value).toBe('Para A')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(screen.queryByLabelText('Nome da grade')).toBeNull())
    expect(renameGrid.mock.calls).toEqual([['automations', 'Para A']])
    expect(screen.getByRole('tab', { name: /^Grade 2/ }).title).toBe('Grade 2')
  })
})
