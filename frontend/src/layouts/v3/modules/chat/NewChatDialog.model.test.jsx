import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { ChatApiError, chatApi } from '../../../../services/chatApi.js'
import NewChatDialog from './NewChatDialog.jsx'

installDialogElementStub()

const AGENTS = [
  { id: 'claude', nome: 'Claude', ia: 'claude' },
  { id: 'codex', nome: 'Codex', ia: 'codex' },
]
const MODELS = [
  { value: 'default', display_name: 'Default', enabled: true },
  { value: 'haiku', display_name: 'Haiku', enabled: true },
  { value: 'opus', display_name: 'Opus', enabled: true },
  { value: 'claude-opus-4', display_name: 'Opus', enabled: true },
  { value: 'old', display_name: 'Old', enabled: false },
]
const CATALOG_FAILED = 'Não foi possível carregar os modelos. Você ainda pode usar o padrão ou escrever um.'
const GENERIC_FAILURE = 'Não foi possível criar o chat. Tente de novo.'
const refusal = (code) => new ChatApiError({ status: 422, code, message: code })

beforeEach(() => {
  vi.spyOn(api, 'fetchAgents').mockResolvedValue(AGENTS)
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue(MODELS)
  vi.spyOn(chatApi, 'createSession').mockResolvedValue({ session_key: 'Pessoal/tn::claude::new001', status: 'new' })
  vi.spyOn(chatApi, 'renameSession').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function setup() {
  const onCreated = vi.fn()
  const onClose = vi.fn()
  render(<NewChatDialog projectRef="Pessoal/tn" projectName="tn" onClose={onClose} onCreated={onCreated} />)
  await act(async () => {})
  return { onCreated, onClose }
}

const modelSelect = () => screen.getByLabelText('Modelo')
const customField = () => screen.getByLabelText('Nome do modelo')
const chooseModel = (value) => fireEvent.change(modelSelect(), { target: { value } })
const typeModel = (value) => fireEvent.change(customField(), { target: { value } })
const chooseAgent = (value) => fireEvent.change(screen.getByLabelText('Agente'), { target: { value } })
const start = () => fireEvent.click(screen.getByRole('button', { name: /Iniciar chat|Abrir terminal/ }))
const sentBody = () => chatApi.createSession.mock.calls.at(-1)[0]

describe('NewChatDialog "Modelo" field', () => {
  it('offers the default first, the enabled entries without "default", the value of repeated names and "Outro…"', async () => {
    await setup()
    expect([...modelSelect().options].map((option) => option.textContent)).toEqual(
      ['Padrão do agente', 'Haiku', 'Opus (opus)', 'Opus (claude-opus-4)', 'Outro…'],
    )
    expect(modelSelect().value).toBe('')
    expect(document.activeElement).toBe(screen.getByLabelText('Agente'))
  })

  it('left on the default, no model is sent', async () => {
    const { onCreated } = await setup()
    start()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(sentBody()).not.toHaveProperty('model')
  })

  it('sends the chosen catalog entry', async () => {
    const { onCreated } = await setup()
    chooseModel('haiku')
    start()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(sentBody().model).toBe('haiku')
  })

  it('sends the typed model trimmed', async () => {
    const { onCreated } = await setup()
    chooseModel('__custom__')
    typeModel('  claude-sonnet-4-5  ')
    start()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(sentBody().model).toBe('claude-sonnet-4-5')
  })

  it('an empty "Outro…" shows the error on the field, creates nothing, and a corrected value goes through', async () => {
    const { onCreated } = await setup()
    chooseModel('__custom__')
    typeModel('   ')
    start()

    expect(screen.getByRole('alert').textContent).toBe('Escreva o nome do modelo.')
    expect(customField().getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(customField())
    expect(chatApi.createSession).not.toHaveBeenCalled()

    typeModel('haiku')
    expect(screen.queryByRole('alert')).toBeNull()
    start()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(sentBody().model).toBe('haiku')
  })

  it('is hidden for a terminal agent, whatever was chosen before', async () => {
    const { onCreated } = await setup()
    chooseModel('__custom__')
    chooseAgent('codex')
    expect(screen.queryByLabelText('Modelo')).toBeNull()
    expect(screen.queryByLabelText('Nome do modelo')).toBeNull()

    start()

    expect(onCreated).toHaveBeenCalled()
    expect(chatApi.createSession).not.toHaveBeenCalled()
  })

  it.each([
    ['invalid_model', 'Esse nome de modelo não é válido.'],
    ['model_not_allowed', 'Este modelo não está liberado.'],
  ])('a %s refusal is shown on the typed field and keeps the form for another try', async (code, text) => {
    chatApi.createSession.mockRejectedValueOnce(refusal(code))
    const { onCreated, onClose } = await setup()
    fireEvent.change(screen.getByLabelText('Título (opcional)'), { target: { value: 'meu título' } })
    chooseModel('__custom__')
    typeModel('--bad')
    start()

    expect((await screen.findByRole('alert')).textContent).toBe(text)
    expect(customField().getAttribute('aria-invalid')).toBe('true')
    expect(customField().value).toBe('--bad')
    expect(screen.getByLabelText('Título (opcional)').value).toBe('meu título')
    expect(onClose).not.toHaveBeenCalled()

    start()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
  })

  it('a refused catalog entry is shown on the list, and another choice clears it', async () => {
    chatApi.createSession.mockRejectedValueOnce(refusal('model_not_allowed'))
    await setup()
    chooseModel('haiku')
    start()

    await screen.findByRole('alert')
    expect(modelSelect().getAttribute('aria-invalid')).toBe('true')
    chooseModel('opus')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('any other failure stays in the footer', async () => {
    chatApi.createSession.mockRejectedValueOnce(refusal('engine_unavailable'))
    await setup()
    chooseModel('haiku')
    start()

    expect((await screen.findByRole('alert')).textContent).toBe(GENERIC_FAILURE)
    expect(modelSelect().getAttribute('aria-invalid')).toBeNull()
  })

  it.each([
    ['fails', () => chatApi.fetchModels.mockRejectedValue(new Error('down'))],
    ['is not a list', () => chatApi.fetchModels.mockResolvedValue({ detail: 'x' })],
  ])('a catalog that %s leaves the default and "Outro…", and the chat is still created', async (_label, breakCatalog) => {
    breakCatalog()
    const { onCreated } = await setup()

    expect(screen.getByText(CATALOG_FAILED)).toBeTruthy()
    expect([...modelSelect().options].map((option) => option.textContent)).toEqual(['Padrão do agente', 'Outro…'])
    start()
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(sentBody()).not.toHaveProperty('model')
  })
})
