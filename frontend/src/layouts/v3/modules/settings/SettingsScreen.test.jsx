import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { NOTIFICATION_SETTINGS_CHANGED_EVENT } from '../../../../hooks/useNotificationSettings.js'
import SettingsScreen from './SettingsScreen.jsx'

const toggle = () => screen.getByRole('checkbox', { name: 'Ativar notificações' })
const loaded = () => waitFor(() => expect(toggle().disabled).toBe(false))

describe('SettingsScreen', () => {
  beforeEach(() => {
    vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({ quiet_hours_enabled: false })
    vi.spyOn(api, 'updateNotificationSettings').mockResolvedValue({ notifications_enabled: false })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('shows notifications on by default', async () => {
    render(<SettingsScreen />)
    expect(screen.getByRole('heading', { level: 1, name: 'Configurações' })).toBeTruthy()
    await loaded()
    expect(toggle().checked).toBe(true)
  })

  it('saves the switch when turned off and tells the other consumers', async () => {
    const heard = vi.fn()
    window.addEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, heard)
    render(<SettingsScreen />)
    await loaded()

    fireEvent.click(toggle())

    expect(api.updateNotificationSettings).toHaveBeenCalledWith({ notifications_enabled: false })
    await waitFor(() => expect(toggle().checked).toBe(false))
    expect(heard).toHaveBeenCalledTimes(1)
    window.removeEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, heard)
  })

  it('keeps the value and shows the error when saving fails', async () => {
    api.updateNotificationSettings.mockRejectedValue(new Error('Sem conexão'))
    render(<SettingsScreen />)
    await loaded()

    fireEvent.click(toggle())

    expect((await screen.findByRole('alert')).textContent).toBe('Sem conexão')
    expect(toggle().checked).toBe(true)
  })

  it('stays disabled and unchecked when the settings cannot be loaded', async () => {
    api.fetchNotificationSettings.mockRejectedValue(new Error('offline'))
    render(<SettingsScreen />)

    await screen.findByRole('alert')

    expect(toggle().disabled).toBe(true)
    expect(toggle().checked).toBe(false)
  })
})
