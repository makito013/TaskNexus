import { useNotificationSettings } from '../../../../hooks/useNotificationSettings.js'
import Panel from '../../components/Panel/Panel.jsx'
import PushSettings from './PushSettings.jsx'

// The master notifications switch, the same value the V2 edits (the hook broadcasts every save, so the sound and the
// browser notice follow without a reload; on by default).
export default function NotificationSettings() {
  const { settings, loading, saving, error, save } = useNotificationSettings()
  // Without the loaded value (still loading, or the load failed) the switch never claims to be on.
  const unknown = settings === null
  const enabled = !unknown && settings.notifications_enabled !== false

  const toggle = (event) => {
    // The hook exposes the failure in `error` and keeps the previous value.
    save({ notifications_enabled: event.target.checked }).catch(() => {})
  }

  return (
    <Panel as="section" className="v3-settings__panel" aria-labelledby="v3-settings-notifications">
      <h2 id="v3-settings-notifications" className="v3-type-title-sm v3-settings__title">Notificações</h2>
      <label className="v3-settings__switch v3-type-body">
        <input
          type="checkbox"
          checked={enabled}
          disabled={loading || saving || unknown}
          onChange={toggle}
          aria-describedby="v3-settings-notifications-help"
        />
        <span>Ativar notificações</span>
      </label>
      <p id="v3-settings-notifications-help" className="v3-type-body-sm v3-settings__help">
        Vale para a V2 e a V3: som, aviso do navegador, push e contador da aba.
      </p>
      {error ? <p role="alert" className="v3-type-body-sm v3-settings__error">{error}</p> : null}
      <PushSettings notificationsOff={settings?.notifications_enabled === false} />
    </Panel>
  )
}
