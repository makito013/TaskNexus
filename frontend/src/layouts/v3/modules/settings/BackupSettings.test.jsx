import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { backupApi } from '../../../../services/backupApi.js'
import { systemApi } from '../../../../services/systemApi.js'
import { MAX_UPLOAD_BYTES } from '../../../../utils/backupText.js'
import SettingsScreen from './SettingsScreen.jsx'

installDialogElementStub()

const ROOT = 'C:\\Users\\ci\\proj'
const refusal = (code, extra = {}) => Object.assign(new Error(`refused: ${code}`), { status: 422, code, mappings: [], ...extra })
const NO_ANSWER = Object.assign(new Error('Sem resposta.'), { status: null, code: null, mappings: [] })
const stagedOf = (extra = {}) => ({
  manifest: { app_version: '0.2.0', created_at: '2027-01-01T12:00:00Z', source: { mode: 'clone', os: 'windows', path_style: 'windows' } },
  staging_id: 's1',
  counts: { cards: 12, tasks: 3, workspaces: 1, projects: 2, chats: 4, automations: 5, agents: 6 },
  secrets_status: 'ok',
  path_groups: [{ prefix: ROOT, os_style: 'windows', items: { projects: 2, chats: 1 }, examples: [], exists_here: false }],
  will_replace_existing: true, missing_files: 0, ended_runs: 0, disabled_automations: 0, settings: {}, ...extra,
})
const CONFIRMED = { restart_required: true, restart_hint: 'Reinicie o servidor (deploy).', pre_import_dir: '/data/backups/pre-import-1', rewritten_paths: 3, discarded_folders: [] }

const settle = (action = () => {}) => act(async () => { action() })
const wait = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const open = async () => {
  const view = render(<SettingsScreen search="?section=backup" theme="light" />)
  await settle()
  return view
}
const button = (name) => screen.getByRole('button', { name })
const click = (name) => settle(() => fireEvent.click(button(name)))
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const exportPart = () => within(screen.getByRole('region', { name: 'Exportar' }))
const importPart = () => within(screen.getByRole('region', { name: 'Importar' }))
const alertText = () => screen.queryByRole('alert')?.textContent ?? null
const isOff = (node) => node.getAttribute('aria-disabled') === 'true'

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(systemApi, 'getSystemInfo').mockResolvedValue({ admin: { system: false, import_backup: true } })
  vi.spyOn(backupApi, 'startExport').mockResolvedValue({ export_id: 'e1', status: 'building' })
  vi.spyOn(backupApi, 'fetchExport').mockResolvedValue({ export_id: 'e1', status: 'building', progress: 0.5 })
  vi.spyOn(backupApi, 'stageImport').mockResolvedValue(stagedOf())
  vi.spyOn(backupApi, 'confirmImport').mockResolvedValue(CONFIRMED)
  vi.spyOn(backupApi, 'fetchLastImport').mockResolvedValue({ last_import: null })
  vi.spyOn(backupApi, 'fetchImportState').mockResolvedValue({ pending: null, last_error: null })
  vi.spyOn(backupApi, 'discardImport').mockResolvedValue({ status: 'discarded' })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetDialogElementStubState()
  window.sessionStorage.clear()
})

describe('exporting', () => {
  const READY = { export_id: 'e1', status: 'ready', progress: 1, size_bytes: 2048, missing_files: 0 }
  const fillPasswords = (password, repeat = password) => {
    const [first, second] = [document.getElementById('v3-backup-password'), document.getElementById('v3-backup-repeat')]
    fireEvent.change(first, { target: { value: password } })
    fireEvent.change(second, { target: { value: repeat } })
  }
  const startExport = async () => {
    fillPasswords('correct horse')
    await click('Gerar backup')
  }

  it.each([
    ['short', 'short', 'Use pelo menos 8 caracteres.', 'v3-backup-password'],
    ['correct horse', 'correct house', 'As senhas não são iguais.', 'v3-backup-repeat'],
  ])('refuses the passwords %s / %s before asking the server', async (password, repeat, message, focused) => {
    await open()
    fillPasswords(password, repeat)
    await click('Gerar backup')
    expect(screen.getByText(message)).toBeTruthy()
    expect(document.activeElement.id).toBe(focused)
    expect(backupApi.startExport).not.toHaveBeenCalled()
  })

  it('follows the backup to the end and lets the browser download it once', async () => {
    const downloads = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() { downloads.push(this.getAttribute('href')) })
    await open()
    await startExport()
    expect(backupApi.startExport).toHaveBeenCalledWith('correct horse')
    expect(screen.getByRole('progressbar', { name: 'Gerando o backup…' }).value).toBe(0.5)

    backupApi.fetchExport.mockResolvedValue({ ...READY, missing_files: 2 })
    await wait(1000)
    expect(exportPart().getByText(/Backup pronto \(2,0 KB\)/)).toBeTruthy()
    expect(exportPart().getByText(/2 arquivos de cards não existem mais/)).toBeTruthy()

    await click('Baixar backup')
    expect(downloads).toEqual(['/api/backup/exports/e1/download'])
    expect(screen.queryByRole('button', { name: 'Baixar backup' })).toBeNull()
    await click('Gerar outro backup')
    expect(button('Gerar backup')).toBeTruthy()
  })

  it('does not download an expired file: it says so and offers another', async () => {
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    backupApi.fetchExport.mockResolvedValue(READY)
    await open()
    await startExport()
    backupApi.fetchExport.mockRejectedValue(refusal('export_not_found', { status: 404, message: 'Gere outro.' }))
    await click('Baixar backup')
    expect(clicked).not.toHaveBeenCalled()
    expect(alertText()).toBe('Gere outro.')
    expect(button('Gerar backup')).toBeTruthy()
  })

  it('keeps following after a lost answer, and ends on a failure', async () => {
    await open()
    await startExport()
    backupApi.fetchExport.mockRejectedValueOnce(NO_ANSWER)
    await wait(1000)
    expect(screen.getByRole('progressbar')).toBeTruthy()
    backupApi.fetchExport.mockResolvedValue({ export_id: 'e1', status: 'failed', progress: 0.5 })
    await wait(1000)
    expect(alertText()).toBe('Não foi possível gerar o backup. Tente de novo.')
  })

  it('finds the backup again after leaving the screen, and forgets one that is gone', async () => {
    const first = await open()
    await startExport()
    first.unmount()
    const asked = backupApi.fetchExport.mock.calls.length
    await wait(5000)
    expect(backupApi.fetchExport).toHaveBeenCalledTimes(asked)

    backupApi.fetchExport.mockResolvedValue(READY)
    const second = await open()
    expect(button('Baixar backup')).toBeTruthy()
    second.unmount()

    backupApi.fetchExport.mockRejectedValue(refusal('export_not_found', { status: 404 }))
    await open()
    expect(button('Gerar backup')).toBeTruthy()
    expect(alertText()).toBeNull()
  })
})

describe('importing', () => {
  const choose = (file = new File(['x'], 'good.tnxbak')) => fireEvent.change(document.getElementById('v3-backup-file'), { target: { files: [file] } })
  const check = async () => {
    choose()
    fireEvent.change(document.getElementById('v3-backup-import-password'), { target: { value: 'correct horse' } })
    await click('Conferir backup')
  }
  const openReview = async (extra) => {
    backupApi.stageImport.mockResolvedValue(stagedOf(extra))
    const view = await open()
    await check()
    return view
  }
  const confirmReplace = async () => {
    await click('Importar')
    await click('Substituir e importar')
  }

  it.each([
    ['hides the import where it is not allowed', () => systemApi.getSystemInfo.mockResolvedValue({ admin: { import_backup: false } }), false],
    ['shows it when the server does not say', () => systemApi.getSystemInfo.mockRejectedValue(new Error('404')), true],
  ])('%s', async (_name, arrange, visible) => {
    arrange()
    await open()
    expect(screen.queryByRole('region', { name: 'Importar' }) !== null).toBe(visible)
    expect(exportPart()).toBeTruthy()
  })

  it('needs a file, and refuses one over the limit without sending it', async () => {
    await open()
    expect(isOff(button('Conferir backup'))).toBe(true)
    const huge = new File(['x'], 'huge.tnxbak')
    Object.defineProperty(huge, 'size', { value: MAX_UPLOAD_BYTES + 1 })
    choose(huge)
    await click('Conferir backup')
    expect(alertText()).toContain('python -m app.backup import')
    expect(backupApi.stageImport).not.toHaveBeenCalled()
  })

  it('shows what is in the backup and what was turned off, before and after confirming', async () => {
    await openReview({
      secrets_status: 'wrong_password', agents_to_reconfigure: [{ id: 'a', name: 'Dev' }], ended_runs: 1, disabled_automations: 2, missing_files: 3, settings: { PROJECTS_DEPTH: '2' },
    })
    expect(backupApi.stageImport.mock.calls[0][1]).toBe('correct horse')
    const text = () => screen.getByRole('region', { name: 'Importar' }).textContent
    expect(importPart().getAllByRole('definition').map((node) => node.textContent)).toEqual(['12', '3', '1', '2', '4', '5', '6'])
    for (const part of ['A senha não confere', 'tela de Agentes, no layout V2: Dev.', '2 automações com gatilho vêm desligadas', '1 execução que não tinha terminado vem encerrada', '3 arquivos de cards já não existiam', 'PROJECTS_DEPTH=2', '2 projetos, 1 chat. Não existe neste computador.']) {
      expect(text()).toContain(part)
    }
    await confirmReplace()
    for (const part of ['Falta reiniciar o servidor.', CONFIRMED.restart_hint, 'tela de Agentes, no layout V2: Dev.', 'Ative de novo as notificações', '2 automações com gatilho vêm desligadas', '1 execução', CONFIRMED.pre_import_dir]) {
      expect(text()).toContain(part)
    }
    expect(document.activeElement.textContent).toBe('Importar')
  })

  it('asks before replacing, with the focus on the way out, and sends only the folders that were filled', async () => {
    await openReview({
      path_groups: [...stagedOf().path_groups, { prefix: 'D:\\other', os_style: 'windows', items: { agents: 1 }, examples: [], exists_here: true }],
    })
    type(ROOT, ' /home/me/proj ')
    await click('Importar')
    expect(backupApi.confirmImport).not.toHaveBeenCalled()
    expect(document.activeElement.textContent).toBe('Cancelar')
    await click('Substituir e importar')
    expect(backupApi.confirmImport).toHaveBeenCalledWith('s1', [{ from_prefix: ROOT, to_prefix: '/home/me/proj' }], true)
  })

  it('asks when the server finds data that was not there before', async () => {
    await openReview({ will_replace_existing: false })
    backupApi.confirmImport.mockRejectedValueOnce(refusal('confirm_replace_required', { status: 409 }))
    await click('Importar')
    expect(backupApi.confirmImport).toHaveBeenLastCalledWith('s1', [], false)
    await click('Substituir e importar')
    expect(backupApi.confirmImport).toHaveBeenLastCalledWith('s1', [], true)
    expect(button('Desfazer importação')).toBeTruthy()
  })

  it('puts each refused folder in its field, adds the one nobody typed and can be sent again', async () => {
    await openReview()
    type(ROOT, '\\\\srv\\share')
    backupApi.confirmImport.mockRejectedValueOnce(refusal('invalid_mapping', {
      mappings: [
        { from_prefix: ROOT, to_prefix: '\\\\srv\\share', message: 'Caminhos de rede não.' },
        { from_prefix: 'E:\\', to_prefix: '', message: 'Escolha uma subpasta.' },
      ],
    }))
    await confirmReplace()
    const first = screen.getByLabelText(ROOT)
    expect(first.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(first)
    expect(screen.getByText('Escolha uma subpasta.')).toBeTruthy()

    type(ROOT, '/srv/a')
    type('E:\\', '/srv/e')
    await confirmReplace()
    expect(backupApi.confirmImport).toHaveBeenLastCalledWith('s1', [{ from_prefix: ROOT, to_prefix: '/srv/a' }, { from_prefix: 'E:\\', to_prefix: '/srv/e' }], true)
  })

  it('treats an import already confirmed as confirmed, and a lost one as a new start', async () => {
    await openReview()
    backupApi.confirmImport.mockRejectedValueOnce(NO_ANSWER)
    await confirmReplace()
    expect(alertText()).toBe('Sem resposta.')
    backupApi.confirmImport.mockRejectedValueOnce(refusal('import_already_confirmed', { status: 409 }))
    await confirmReplace()
    expect(screen.getByText(/Reinicie o servidor/)).toBeTruthy()

    backupApi.discardImport.mockRejectedValueOnce(refusal('staging_not_found', { status: 404 }))
    await click('Desfazer importação')
    expect(alertText()).toContain('não está mais pendente')

    await check()
    backupApi.confirmImport.mockRejectedValueOnce(refusal('staging_not_found', { status: 404 }))
    await confirmReplace()
    expect(alertText()).toContain('Envie o arquivo de novo')
    expect(button('Conferir backup')).toBeTruthy()
  })

  it('takes back a confirmed import', async () => {
    await openReview()
    await confirmReplace()
    await click('Desfazer importação')
    expect(backupApi.discardImport).toHaveBeenCalledWith('s1')
    expect(importPart().getByRole('status').textContent).toContain('Importação desfeita')
  })

  describe('with an import already waiting for the restart', () => {
    const PENDING = {
      staging_id: 'earlier', confirmed_at: 1798800000, secrets_status: 'wrong_password', agents_to_reconfigure: [{ id: 'a', name: 'Dev' }],
      ended_runs: 0, disabled_automations: 2, discarded_folders: [], pre_import_dir: '/data/backups/pre-import-0',
    }
    const pendingIs = (pending) => backupApi.fetchImportState.mockResolvedValue({ pending, last_error: null })

    it('shows it instead of the form, keeps it when leaving and can undo it', async () => {
      pendingIs(PENDING)
      const view = await open()
      const text = screen.getByRole('region', { name: 'Importar' }).textContent
      for (const part of ['Falta reiniciar o servidor.', PENDING.pre_import_dir, 'layout V2: Dev.', '2 automações com gatilho']) expect(text).toContain(part)
      expect(screen.queryByRole('button', { name: 'Conferir backup' })).toBeNull()
      view.unmount()
      expect(backupApi.discardImport).not.toHaveBeenCalled()

      await open()
      pendingIs(null)
      await click('Desfazer importação')
      expect(backupApi.discardImport).toHaveBeenCalledWith('earlier')
      expect(button('Conferir backup')).toBeTruthy()
    })

    it('does not say that nothing changes when another one is cancelled', async () => {
      await openReview()
      pendingIs(PENDING)
      await click('Cancelar')
      expect(backupApi.discardImport).toHaveBeenCalledWith('s1')
      expect(screen.queryByText(/Nada foi alterado/)).toBeNull()
      expect(button('Desfazer importação')).toBeTruthy()
    })

    it('does not take the place of a check that already started', async () => {
      let answer
      backupApi.fetchImportState.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      await openReview()
      await settle(() => answer({ pending: PENDING, last_error: null }))
      expect(button('Importar')).toBeTruthy()
    })
  })

  describe('leaving the screen', () => {
    it('discards what was only checked', async () => {
      const view = await openReview()
      view.unmount()
      expect(backupApi.discardImport).toHaveBeenCalledWith('s1')
    })

    it('discards a check that only ends later', async () => {
      let answer
      backupApi.stageImport.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      const view = await open()
      await check()
      view.unmount()
      expect(backupApi.discardImport).not.toHaveBeenCalled()
      await settle(() => answer(stagedOf()))
      expect(backupApi.discardImport).toHaveBeenCalledWith('s1')
    })

    it('never undoes a confirmed import, nor one being confirmed', async () => {
      let answer
      backupApi.confirmImport.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      const view = await openReview()
      await confirmReplace()
      view.unmount()
      await settle(() => answer(CONFIRMED))
      expect(backupApi.discardImport).not.toHaveBeenCalled()
    })
  })
})

describe('after the restart', () => {
  const LAST = { imported_at: 1798800000.5, secrets_status: 'wrong_password', agents_to_reconfigure: [{ id: 'claude-1', name: 'Dev' }, { id: 'gemini-1', name: 'QA' }] }
  const lastImportIs = (extra) => backupApi.fetchLastImport.mockResolvedValue({ last_import: { ...LAST, ...extra } })
  afterEach(() => window.localStorage.clear())

  it('names the agents to configure again and asks to turn the notifications on, until it is dismissed', async () => {
    lastImportIs()
    const view = await open()
    expect(screen.getByText(/tela de Agentes, no layout V2: Dev, QA\./)).toBeTruthy()
    expect(screen.getByText(/Ative de novo as notificações em cada celular/)).toBeTruthy()
    await click('Entendi')
    expect(screen.queryByText(/Dev, QA/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Backup' }))

    view.unmount()
    await open()
    expect(screen.queryByText(/Dev, QA/)).toBeNull()
    cleanup()
    lastImportIs({ imported_at: 1798900000 })
    await open()
    expect(screen.getByText(/Dev, QA/)).toBeTruthy()
  })

  it('says that an import could not be applied, until it is dismissed', async () => {
    backupApi.fetchImportState.mockResolvedValue({ pending: null, last_error: { failed_at: 5 } })
    const view = await open()
    expect(screen.getByText(/não pôde ser aplicada/)).toBeTruthy()
    expect(screen.getByText(/Os dados anteriores continuam em uso/)).toBeTruthy()
    await click('Entendi')
    expect(screen.queryByText(/não pôde ser aplicada/)).toBeNull()
    view.unmount()
    await open()
    expect(screen.queryByText(/não pôde ser aplicada/)).toBeNull()
  })

  it('still speaks of the notifications when every agent is ready', async () => {
    lastImportIs({ agents_to_reconfigure: [] })
    await open()
    expect(screen.queryByText(/tela de Agentes/)).toBeNull()
    expect(screen.getByText(/Ative de novo as notificações/)).toBeTruthy()
  })

  it.each([
    ['the secrets came', () => lastImportIs({ secrets_status: 'ok', agents_to_reconfigure: [] })],
    ['the server did not answer', () => backupApi.fetchLastImport.mockRejectedValue(NO_ANSWER)],
  ])('says nothing when %s', async (_name, prepare) => {
    prepare()
    await open()
    expect(screen.queryByRole('button', { name: 'Entendi' })).toBeNull()
    expect(alertText()).toBeNull()
  })
})
