import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { backupApi } from '../services/backupApi.js'
import { systemApi } from '../services/systemApi.js'
import { BackupSettings } from './BackupSettings.jsx'

const STAGED = {
  manifest: { app_version: '0.2.0', created_at: '2027-01-01T12:00:00Z', source: { os: 'windows' } }, staging_id: 's1',
  counts: { cards: 12 }, secrets_status: 'ok', will_replace_existing: true, missing_files: 0, ended_runs: 1,
  disabled_automations: 2, settings: {},
  path_groups: [{ prefix: 'C:\\proj', os_style: 'windows', items: { projects: 2 }, examples: [], exists_here: false }],
}
const settle = (action = () => {}) => act(async () => { action() })
const click = (name) => settle(() => fireEvent.click(screen.getByRole('button', { name })))

describe('BackupSettings (V2)', () => {
  beforeEach(() => {
    vi.spyOn(systemApi, 'getSystemInfo').mockResolvedValue({ admin: { import_backup: true } })
    vi.spyOn(backupApi, 'stageImport').mockResolvedValue(STAGED)
    vi.spyOn(backupApi, 'confirmImport').mockResolvedValue({ restart_hint: 'Reinicie o servidor.', pre_import_dir: '/b/pre', discarded_folders: [] })
    vi.spyOn(backupApi, 'fetchLastImport').mockResolvedValue({ last_import: null })
    vi.spyOn(backupApi, 'fetchImportState').mockResolvedValue({ pending: null, last_error: null })
    vi.spyOn(backupApi, 'discardImport').mockResolvedValue({})
    vi.spyOn(backupApi, 'startExport').mockResolvedValue({ export_id: 'e1' })
    vi.spyOn(backupApi, 'fetchExport').mockResolvedValue({ status: 'ready', progress: 1, size_bytes: 1024, missing_files: 0 })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.sessionStorage.clear()
  })

  it('exports with a password typed twice', async () => {
    render(<BackupSettings />)
    await settle()
    fireEvent.change(screen.getByLabelText('Senha do backup'), { target: { value: 'correct horse' } })
    await click('Gerar backup')
    expect(screen.getByText('As senhas não são iguais.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Repita a senha'), { target: { value: 'correct horse' } })
    await click('Gerar backup')
    expect(backupApi.startExport).toHaveBeenCalledWith('correct horse')
    expect(screen.getByRole('button', { name: 'Baixar backup' })).toBeTruthy()
  })

  it('names the agents the last import left without tokens, until it is dismissed', async () => {
    backupApi.fetchLastImport.mockResolvedValue({
      last_import: { imported_at: 1, secrets_status: 'wrong_password', agents_to_reconfigure: [{ id: 'a', name: 'Dev' }] },
    })
    render(<BackupSettings />)
    await settle()
    expect(screen.getByText(/tela de Agentes, no layout V2: Dev\./)).toBeTruthy()
    expect(screen.getByText(/Ative de novo as notificações/)).toBeTruthy()
    await click('Entendi')
    expect(screen.queryByText(/tela de Agentes/)).toBeNull()
    window.localStorage.clear()
  })

  it('shows the import that waits for the restart and the one that could not be applied', async () => {
    backupApi.fetchImportState.mockResolvedValue({
      pending: { staging_id: 'p', secrets_status: 'ok', ended_runs: 0, disabled_automations: 0, discarded_folders: [], pre_import_dir: '/b/pre-0' },
      last_error: { failed_at: 5 },
    })
    render(<BackupSettings />)
    await settle()
    expect(screen.getByRole('button', { name: 'Desfazer importação' })).toBeTruthy()
    expect(screen.getByText(/\/b\/pre-0/)).toBeTruthy()
    expect(screen.getByText(/não pôde ser aplicada/)).toBeTruthy()
  })

  it('imports only after the replacement is confirmed, and keeps saying what was turned off', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<BackupSettings />)
    await settle()
    fireEvent.change(screen.getByLabelText('Arquivo do backup (.tnxbak)'), { target: { files: [new File(['x'], 'a.tnxbak')] } })
    await click('Conferir backup')
    expect(screen.getByText(/2 automações com gatilho vêm desligadas/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('C:\\proj'), { target: { value: '/srv/proj' } })
    await click('Importar')
    expect(backupApi.confirmImport).not.toHaveBeenCalled()
    ask.mockReturnValue(true)
    await click('Importar')
    expect(backupApi.confirmImport).toHaveBeenCalledWith('s1', [{ from_prefix: 'C:\\proj', to_prefix: '/srv/proj' }], true)
    expect(screen.getByText('Reinicie o servidor.')).toBeTruthy()
    expect(screen.getByText(/2 automações com gatilho vêm desligadas/)).toBeTruthy()
  })
})
