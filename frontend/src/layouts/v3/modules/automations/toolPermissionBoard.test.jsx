import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import ToolPermissionList from './ToolPermissionList.jsx'
import OnFinishCard from './OnFinishCard.jsx'
import TriggerCard from './TriggerCard.jsx'
import { BOARD_COLUMNS, CAPABILITIES } from './automationsFixtures.js'
import { emptyForm } from './editorModel.js'

afterEach(() => cleanup())

// Lot 3.5 F4 (Designer F4.1-F4.3): `mover_card` in the "Board" group, the note of "Ao finalizar" and the attribution
// text of the trigger card.
const MOVE = 'mcp__escritorio-cards__mover_card'
const ASK = 'mcp__escritorio-cards__perguntar_card'
const TOOLS = [
  { name: 'Read', group: 'read', label: 'Ler arquivos dentro das pastas do projeto', approve_all_default: true },
  { name: 'Bash', group: 'shell', label: 'Rodar comandos no Bash', approve_all_default: true },
  { name: 'Agent', group: 'subagents', label: 'Abrir subagentes', approve_all_default: false },
  { name: MOVE, group: 'board', label: 'Mover um card de coluna no Board', approve_all_default: true },
  { name: ASK, group: 'board', label: 'Criar perguntas num card para você responder', approve_all_default: true },
]

function renderList(form) {
  const onChange = vi.fn()
  const full = { permissionMode: 'tool_list', allowedTools: [], approveAllConfirmed: false, ...form }
  render(<ToolPermissionList tools={TOOLS} form={full} onChange={onChange} />)
  return onChange
}

describe('ToolPermissionList, Board group', () => {
  it('shows the Board group last, with its caption and mover_card unchecked by default', () => {
    renderList({ allowedTools: ['Read'] })
    const groups = screen.getAllByRole('region').map((group) => group.getAttribute('aria-label'))
    expect(groups.at(-1)).toBe('Board')
    const board = screen.getByRole('region', { name: 'Board' })
    expect(within(board).getByText(/Libere para escrever no comando “no final, mova o card para…”/)).toBeTruthy()
    expect(within(board).getByText(/O movimento leva a marca desta execução\./)).toBeTruthy()
    const box = within(board).getByRole('checkbox', { name: new RegExp(MOVE) })
    expect(box.checked).toBe(false)
    expect(within(board).getByText('Mover um card de coluna no Board')).toBeTruthy()
  })

  it('checks mover_card into the list', () => {
    const onChange = renderList({ allowedTools: ['Read'] })
    fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(MOVE) }))
    expect(onChange).toHaveBeenCalledWith({ allowedTools: ['Read', MOVE] })
  })

  it('offers perguntar_card unchecked, and checking it grants nothing else', () => {
    const onChange = renderList({ allowedTools: ['Read', MOVE] })
    const box = screen.getByRole('checkbox', { name: new RegExp(ASK) })
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(onChange).toHaveBeenCalledWith({ allowedTools: ['Read', MOVE, ASK] })
  })

  it('shows a saved mover_card checked in the Board group, never under "Conectores liberados"', () => {
    renderList({ allowedTools: ['Read', MOVE] })
    const board = screen.getByRole('region', { name: 'Board' })
    expect(within(board).getByRole('checkbox', { name: new RegExp(MOVE) }).checked).toBe(true)
    expect(screen.queryByRole('region', { name: 'Conectores liberados' })).toBeNull()
  })

  it('lets the long tool name break inside its row', () => {
    renderList({})
    const name = screen.getByText(MOVE)
    expect(name.className).toContain('v3-type-mono-sm')
    expect(name.closest('label').className).toContain('v3-auto-check')
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'Automations.css'), 'utf8')
    expect(css).toMatch(/\.v3-auto-check > span \{[^}]*overflow-wrap: anywhere/)
  })

  it('hides the list (and the Board group) with "Aprovar tudo"', () => {
    renderList({ permissionMode: 'approve_all', approveAllConfirmed: true })
    expect(screen.queryByRole('region', { name: 'Board' })).toBeNull()
  })
})

function renderOnFinish({ kind = 'claude', form = {} } = {}) {
  const base = emptyForm(CAPABILITIES)
  const merged = { ...base, ...form, onFinish: { ...base.onFinish, moveEnabled: true, moveColumn: 'teste', ...(form.onFinish ?? {}) } }
  render(
    <OnFinishCard
      form={merged}
      capabilities={CAPABILITIES}
      kind={kind}
      agentCaps={CAPABILITIES.capabilities[kind]}
      columns={{ status: 'ready', columns: BOARD_COLUMNS }}
      problem={() => undefined}
      onChange={vi.fn()}
    />,
  )
}

// F4 reservation 1 (L1-1): the step is skipped only when the card left the column it was in when the run opened (a move
// into that same column, or out and back, does not skip it), so the texts name that column instead of "any move".
const NOTE = /^O agente também pode mover o card\. Se ele tirar o card da coluna em que estava quando a execução abriu, este passo é pulado e a execução registra “Mover pulado”\.$/
const MOVE_HELP = 'Só move se o card ainda estiver na coluna em que estava quando a execução abriu. Se o card saiu dessa coluna, o passo é pulado sem erro.'

describe('OnFinishCard, note when the agent may move the card', () => {
  it('says the step is skipped only when the card left the column of the start, never for any move', () => {
    renderOnFinish({ form: { permissionMode: 'approve_all', allowedTools: [] } })
    expect(screen.getByText(MOVE_HELP)).toBeTruthy()
    const note = screen.getByText(NOTE)
    expect(note.textContent).not.toMatch(/Se ele mover antes/)
    expect(screen.queryByText(/Se o agente já moveu o card/)).toBeNull()
  })

  it('shows the note with mover_card checked in the list', () => {
    renderOnFinish({ form: { permissionMode: 'tool_list', allowedTools: ['Read', MOVE] } })
    expect(screen.getByText(NOTE).closest('[role="note"]')).toBeTruthy()
  })

  it('shows the note with "Aprovar tudo"', () => {
    renderOnFinish({ form: { permissionMode: 'approve_all', allowedTools: [] } })
    expect(screen.getByText(NOTE)).toBeTruthy()
  })

  it('has no note without mover_card, without the move step, or with the codex', () => {
    renderOnFinish({ form: { permissionMode: 'tool_list', allowedTools: ['Read'] } })
    expect(screen.queryByText(NOTE)).toBeNull()
    cleanup()
    renderOnFinish({ form: { permissionMode: 'approve_all', onFinish: { moveEnabled: false, moveColumn: '' } } })
    expect(screen.queryByText(NOTE)).toBeNull()
    cleanup()
    renderOnFinish({ kind: 'codex', form: { permissionMode: 'tool_list', allowedTools: [MOVE] } })
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(screen.getByText(/No codex, as ferramentas de card do Escritório não funcionam/)).toBeTruthy()
  })
})

describe('TriggerCard, attribution text', () => {
  it('says only Claude in the chat and "Mover card" are recognised, and the hourly limit protects the rest', () => {
    render(<TriggerCard capabilities={CAPABILITIES} enabled onEnabledChange={vi.fn()} projectName="TaskNexus" />)
    const note = screen.getByRole('note')
    expect(note.textContent).toBe(
      'Só dá para saber que um card foi movido por uma automação quando foi o Claude (dentro do chat) ou o “Mover card” do '
      + 'ao finalizar. Se um agente de terminal (como o codex), o terminal ou um script mover cards, o limite de 3 por hora '
      + 'é a única proteção.',
    )
  })
})
