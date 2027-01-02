import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { NOTIFICATION_SETTINGS_CHANGED_EVENT } from '../../../../hooks/useNotificationSettings.js'
import { AssistantPrefsProvider } from '../../components/Assistant/AssistantPrefsContext.jsx'
import SettingsScreen from './SettingsScreen.jsx'

const NOTIFICATIONS = '?section=notifications'
const ASSISTANT = '?section=assistant'

const toggle = () => screen.getByRole('checkbox', { name: 'Ativar notificações' })
const loaded = () => waitFor(() => expect(toggle().disabled).toBe(false))
const renderAssistant = () => render(
  <AssistantPrefsProvider><SettingsScreen search={ASSISTANT} theme="light" /></AssistantPrefsProvider>,
)

describe('SettingsScreen', () => {
  beforeEach(() => {
    vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({ quiet_hours_enabled: false })
    vi.spyOn(api, 'updateNotificationSettings').mockResolvedValue({ notifications_enabled: false })
    vi.spyOn(api, 'fetchBoardSettings').mockResolvedValue({ done_files_retention_days: 0 })
    vi.spyOn(api, 'fetchBoardFilesUsage').mockResolvedValue({
      as_of: 1, done_column: { slug: 'feito', label: 'Feito' }, total: { files: 0, bytes: 0 }, deletable: { files: 0, bytes: 0 },
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
  })

  it('shows notifications on by default', async () => {
    render(<SettingsScreen search={NOTIFICATIONS} />)
    expect(screen.getByRole('heading', { level: 1, name: 'Configurações' })).toBeTruthy()
    await loaded()
    expect(toggle().checked).toBe(true)
  })

  it('saves the switch when turned off and tells the other consumers', async () => {
    const heard = vi.fn()
    window.addEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, heard)
    render(<SettingsScreen search={NOTIFICATIONS} />)
    await loaded()

    fireEvent.click(toggle())

    expect(api.updateNotificationSettings).toHaveBeenCalledWith({ notifications_enabled: false })
    await waitFor(() => expect(toggle().checked).toBe(false))
    expect(heard).toHaveBeenCalledTimes(1)
    window.removeEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, heard)
  })

  it('keeps the value and shows the error when saving fails', async () => {
    api.updateNotificationSettings.mockRejectedValue(new Error('Sem conexão'))
    render(<SettingsScreen search={NOTIFICATIONS} />)
    await loaded()

    fireEvent.click(toggle())

    expect((await screen.findByRole('alert')).textContent).toBe('Sem conexão')
    expect(toggle().checked).toBe(true)
  })

  it('stays disabled and unchecked when the settings cannot be loaded', async () => {
    api.fetchNotificationSettings.mockRejectedValue(new Error('offline'))
    render(<SettingsScreen search={NOTIFICATIONS} />)

    await screen.findByRole('alert')

    expect(toggle().disabled).toBe(true)
    expect(toggle().checked).toBe(false)
  })

  it('has the block of this device in the notifications panel, which jsdom cannot offer', async () => {
    render(<SettingsScreen search={NOTIFICATIONS} />)
    await loaded()
    const panel = within(screen.getByRole('region', { name: 'Notificações' }))
    expect(panel.getByRole('group', { name: 'Neste aparelho' }).textContent).toContain('Este navegador não oferece notificações')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('has the categories in order, as links, and shows one panel at a time', async () => {
    const { rerender } = render(<SettingsScreen theme="light" />)
    const menu = within(screen.getByRole('navigation', { name: 'Categorias de configurações' }))
    expect(menu.getAllByRole('link').map((node) => [node.textContent, node.getAttribute('href')])).toEqual([
      ['Geral', '/settings?section=general'],
      ['Assistente', '/settings?section=assistant'],
      ['Notificações', '/settings?section=notifications'],
      ['Board', '/settings?section=board'],
      ['Backup', '/settings?section=backup'],
    ])
    const panels = () => screen.getAllByRole('heading', { level: 2 }).map((node) => node.textContent)
    expect(panels()).toEqual(['Geral'])
    // The panels that are not open ask nothing from the server.
    expect(api.fetchNotificationSettings).not.toHaveBeenCalled()
    expect(api.fetchBoardFilesUsage).not.toHaveBeenCalled()
    rerender(<SettingsScreen search={ASSISTANT} theme="light" />)
    expect(panels()).toEqual(['Menu e assistente'])
    rerender(<SettingsScreen search={NOTIFICATIONS} theme="light" />)
    await loaded()
    expect(panels()).toEqual(['Notificações'])
    expect(api.fetchBoardFilesUsage).not.toHaveBeenCalled()
    rerender(<SettingsScreen search="?section=board" theme="light" />)
    await waitFor(() => expect(screen.getByLabelText('Guardar arquivos por quantos dias').value).toBe('0'))
    expect(panels()).toEqual(['Board'])
  })

  it('offers the two themes and hands the choice to the shell', () => {
    const setTheme = vi.fn()
    render(<SettingsScreen theme="light" setTheme={setTheme} />)
    const group = within(screen.getByRole('group', { name: 'Tema' }))
    expect(group.getAllByRole('radio').map((node) => node.checked)).toEqual([true, false])
    fireEvent.click(group.getByRole('radio', { name: 'Escuro' }))
    expect(setTheme).toHaveBeenCalledWith('dark')
  })

  it('describes the switch of the assistant, and says where the notices are while it is off', () => {
    renderAssistant()
    const show = screen.getByRole('switch', { name: 'Mostrar o assistente' })
    const help = () => document.getElementById(show.getAttribute('aria-describedby')).textContent
    expect(show.checked).toBe(true)
    expect(help()).toBe('Vale só para este aparelho.')
    fireEvent.click(show)
    expect(show.checked).toBe(false)
    expect(help()).toBe('Vale só para este aparelho. Os avisos continuam no menu lateral.')
  })

  it('offers the robots and the plain menu, and says the badges show in both', () => {
    renderAssistant()
    const group = screen.getByRole('group', { name: 'Menu lateral' })
    expect(document.getElementById(group.getAttribute('aria-describedby')).textContent).toBe('Os selos de pergunta, erro e novidade aparecem nos dois.')
    const radios = () => within(group).getAllByRole('radio').map((node) => node.checked)
    expect(radios()).toEqual([true, false])
    fireEvent.click(within(group).getByRole('radio', { name: 'Menu normal (ícones e nomes)' }))
    expect(radios()).toEqual([false, true])
  })

  it('says when the browser did not keep a choice, which still holds', () => {
    renderAssistant()
    expect(screen.queryByRole('alert')).toBeNull()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    fireEvent.click(screen.getByRole('radio', { name: 'Kan' }))
    expect(screen.getByRole('radio', { name: 'Kan' }).checked).toBe(true)
    expect(screen.getByRole('alert').textContent).toBe('Este navegador não salvou a escolha. Ela vale até você recarregar.')
  })

  it('says the same about the theme, in its own section', () => {
    render(<SettingsScreen theme="dark" themeUnsaved />)
    expect(within(screen.getByRole('region', { name: 'Geral' })).getByRole('alert').textContent).toContain('não salvou')
  })
})
