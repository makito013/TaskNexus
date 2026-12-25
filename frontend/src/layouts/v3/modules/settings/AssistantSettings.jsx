import { AUTO_PET } from '../../components/Assistant/assistantPrefs.js'
import { useAssistantPrefs } from '../../components/Assistant/AssistantPrefsContext.jsx'
import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { PET_IDS, PET_NAMES } from '../../components/Pet/petShapes.js'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { Choice, UnsavedNotice } from './SettingsParts.jsx'

const RAIL_CHOICES = [['robots', 'Robôs'], ['plain', 'Menu normal (ícones e nomes)']]

// The robots by name only: which module each one belongs to is not a promise of this choice.
const PET_CHOICES = [[AUTO_PET, 'Automático (robô do produto aberto)'], ...PET_IDS.map((id) => [id, PET_NAMES[id]])]

// On this device: how the module rail looks, and whether the floating assistant shows, which robot it is and where it stands.
export default function AssistantSettings() {
  const { enabled, pet, railStyle, place, unsaved, setEnabled, setPet, setRailStyle, resetPlace } = useAssistantPrefs()
  const announce = useAnnounce()
  const toast = useToast()
  const atDefaultPlace = place === null

  const toggle = (event) => {
    const next = event.target.checked
    setEnabled(next)
    if (next) announce('Assistente ligado neste aparelho.')
    else toast.push({ text: 'Assistente desligado neste aparelho.' })
  }
  const goToDefaultPlace = () => {
    if (atDefaultPlace) return
    resetPlace()
    announce('Assistente na posição padrão.')
  }

  return (
    <Panel as="section" className="v3-settings__panel" aria-labelledby="v3-settings-assistant">
      <h2 id="v3-settings-assistant" className="v3-type-title-sm v3-settings__title">Menu e assistente</h2>
      <fieldset className="v3-settings__choices" aria-describedby="v3-settings-rail-help">
        <legend className="v3-type-label">Menu lateral</legend>
        {RAIL_CHOICES.map(([value, label]) => (
          <Choice key={value} name="v3-settings-rail" label={label} checked={railStyle === value} onSelect={() => setRailStyle(value)} />
        ))}
      </fieldset>
      <p id="v3-settings-rail-help" className="v3-type-body-sm v3-settings__help">
        Os selos de pergunta, erro e novidade aparecem nos dois.
      </p>
      <label className="v3-settings__switch v3-type-body">
        <input type="checkbox" role="switch" checked={enabled} onChange={toggle} aria-describedby="v3-settings-assistant-help" />
        <span>Mostrar o assistente</span>
      </label>
      <p id="v3-settings-assistant-help" className="v3-type-body-sm v3-settings__help">
        {`Vale só para este aparelho.${enabled ? '' : ' Os avisos continuam no menu lateral.'}`}
      </p>
      <fieldset className="v3-settings__choices">
        <legend className="v3-type-label">Robô</legend>
        {PET_CHOICES.map(([value, label]) => (
          <Choice key={value} name="v3-settings-pet" label={label} checked={pet === value} onSelect={() => setPet(value)} />
        ))}
      </fieldset>
      <div>
        {/* Not `disabled`: the focus would fall on the body right after the click. */}
        <Button aria-disabled={atDefaultPlace ? 'true' : undefined} onClick={goToDefaultPlace}>
          Voltar para a posição padrão
        </Button>
      </div>
      {unsaved ? <UnsavedNotice /> : null}
    </Panel>
  )
}
