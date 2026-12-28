import { useNotificationSettings } from '../../../../hooks/useNotificationSettings.js'
import Panel from '../../components/Panel/Panel.jsx'
import AssistantSettings from './AssistantSettings.jsx'
import GeneralSettings from './GeneralSettings.jsx'
import './Settings.css'

// The V3 settings screen: the theme and the assistant, kept on this device, and the master notifications switch, the same
// value the V2 edits (the hook broadcasts every save, so the sound and the browser notice follow without a reload; on by
// default).
//   theme, setTheme, themeUnsaved: of the shell (useV3Theme)
export default function SettingsScreen({ theme, setTheme, themeUnsaved = false }) {
  const { settings, loading, saving, error, save } = useNotificationSettings()
  // Without the loaded value (still loading, or the load failed) the switch never claims to be on.
  const unknown = settings === null
  const enabled = !unknown && settings.notifications_enabled !== false

  const toggle = (event) => {
    // The hook exposes the failure in `error` and keeps the previous value.
    save({ notifications_enabled: event.target.checked }).catch(() => {})
  }

  return (
    <div className="v3-screen">
      <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title">Configurações</h1>

      <GeneralSettings theme={theme} setTheme={setTheme} themeUnsaved={themeUnsaved} />
      <AssistantSettings />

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
      </Panel>
    </div>
  )
}
