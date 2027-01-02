import Panel from '../../components/Panel/Panel.jsx'
import LanguageSettings from './LanguageSettings.jsx'
import { Choice, UnsavedNotice } from './SettingsParts.jsx'

const THEME_CHOICES = [['light', 'Claro'], ['dark', 'Escuro']]

// What holds for the whole app on this device. The theme belongs to the shell, which hands it in; the language is a block of
// its own, hidden until there is more than one to choose.
export default function GeneralSettings({ theme, setTheme, themeUnsaved }) {
  return (
    <Panel as="section" className="v3-settings__panel" aria-labelledby="v3-settings-general">
      <h2 id="v3-settings-general" className="v3-type-title-sm v3-settings__title">Geral</h2>
      <fieldset className="v3-settings__choices">
        <legend className="v3-type-label">Tema</legend>
        {THEME_CHOICES.map(([value, label]) => (
          <Choice key={value} name="v3-settings-theme" label={label} checked={theme === value} onSelect={() => setTheme(value)} />
        ))}
      </fieldset>
      {themeUnsaved ? <UnsavedNotice /> : null}
      <LanguageSettings />
    </Panel>
  )
}
