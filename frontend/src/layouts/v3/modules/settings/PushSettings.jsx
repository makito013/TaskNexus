import { useEffect, useRef } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { PUSH_ERROR, PUSH_STATE, usePushDevice } from './usePushDevice.js'

const STATE_TEXT = {
  [PUSH_STATE.CHECKING]: 'Verificando as notificações neste aparelho…',
  [PUSH_STATE.INSECURE]: 'As notificações exigem conexão segura. Abra o TaskNexus pelo endereço HTTPS (Tailscale) ou, no próprio computador do servidor, por localhost.',
  [PUSH_STATE.IOS_NOT_INSTALLED]: 'No iPhone e no iPad, primeiro instale o TaskNexus: no Safari, toque em Compartilhar e em “Adicionar à Tela de Início”. Depois abra pelo novo ícone e volte a Configurações.',
  [PUSH_STATE.UNSUPPORTED]: 'Este navegador não oferece notificações com o app fechado. Atualize o navegador ou use outro. No iPhone e no iPad é preciso iOS 16.4 ou mais novo.',
  [PUSH_STATE.DENIED]: 'As notificações estão bloqueadas. Permita as notificações deste site nas configurações do navegador (no app instalado, nos ajustes do aparelho) e volte para esta tela.',
  [PUSH_STATE.SERVER_UNAVAILABLE]: 'O servidor do TaskNexus não está preparado para enviar notificações. Confira a instalação do servidor.',
  [PUSH_STATE.ACTIVE]: 'Ativo. Este aparelho recebe avisos mesmo com o TaskNexus fechado.',
  [PUSH_STATE.GRANTED]: 'A permissão foi concedida, mas este aparelho ainda não recebe avisos com o TaskNexus fechado.',
  [PUSH_STATE.NOT_ASKED]: 'Receba avisos neste aparelho mesmo com o TaskNexus fechado. O navegador vai pedir sua permissão.',
}
const ENABLING_TEXT = 'Se o navegador perguntar, permita as notificações.'
const DISMISSED_TEXT = 'A permissão não foi concedida. Para pedir de novo, toque em “Ativar neste aparelho”.'
const STILL_ACTIVE_TEXT = 'Este aparelho continua recebendo avisos.'
const SWITCHED_OFF_TEXT = 'Este aparelho está inscrito, mas as notificações estão desativadas na opção acima. Nenhum aviso será enviado.'

const ERROR_TEXT = {
  [PUSH_ERROR.LIMIT]: 'O limite de aparelhos com notificações foi atingido. Desative em um aparelho que você não usa mais e tente de novo.',
  [PUSH_ERROR.SERVER]: 'Não foi possível falar com o servidor. Este aparelho não foi ativado.',
  [PUSH_ERROR.ACTIVATION]: 'Não foi possível ativar neste aparelho. Tente de novo.',
  [PUSH_ERROR.DEACTIVATION]: 'Não foi possível desativar neste aparelho. Tente de novo.',
}

const WITH_BUTTON = [PUSH_STATE.ACTIVE, PUSH_STATE.GRANTED, PUSH_STATE.NOT_ASKED]
const BUSY_LABEL = { enabling: 'Ativando…', disabling: 'Desativando…' }

function textFor({ state, busy, error, dismissed, notificationsOff }) {
  if (busy) return busy === 'enabling' ? ENABLING_TEXT : null
  if (state === PUSH_STATE.ACTIVE && error) return STILL_ACTIVE_TEXT
  if (state === PUSH_STATE.ACTIVE && notificationsOff) return SWITCHED_OFF_TEXT
  if (state === PUSH_STATE.NOT_ASKED && dismissed) return DISMISSED_TEXT
  return STATE_TEXT[state]
}

// Turns Web Push on and off on this device. The switch above it is of the whole installation, and this never touches it.
//   notificationsOff: that switch is known to be off
export default function PushSettings({ notificationsOff = false }) {
  const { state, busy, error: lastError, dismissed, enable, disable } = usePushDevice()
  const announce = useAnnounce()
  const headingRef = useRef(null)
  const buttonFocusedRef = useRef(false)

  const active = state === PUSH_STATE.ACTIVE
  const hasButton = busy !== null || WITH_BUTTON.includes(state)
  // The state may have changed outside since the action failed: a failure to turn on says nothing once it is on.
  const error = hasButton && active === (lastError === PUSH_ERROR.DEACTIVATION) ? lastError : null
  const text = textFor({ state, busy, error, dismissed, notificationsOff })

  // The button goes away when the permission is denied, and the focus must not go with it.
  useEffect(() => {
    if (hasButton || !buttonFocusedRef.current) return
    buttonFocusedRef.current = false
    headingRef.current.focus()
  }, [hasButton])

  const onClick = async () => {
    if (busy) return
    if (active) {
      if (await disable()) announce('Notificações desativadas neste aparelho.')
    } else if (await enable()) announce('Notificações ativadas neste aparelho.')
  }

  return (
    <div role="group" className="v3-settings__group" aria-labelledby="v3-settings-push">
      <h3 id="v3-settings-push" ref={headingRef} tabIndex={-1} className="v3-type-label v3-settings__title">Neste aparelho</h3>
      {text ? <p id="v3-settings-push-help" className="v3-type-body-sm v3-settings__help">{text}</p> : null}
      {error ? <p role="alert" className="v3-type-body-sm v3-settings__error">{ERROR_TEXT[error]}</p> : null}
      {hasButton ? (
        <Button
          className="v3-settings__device-button"
          aria-busy={busy ? 'true' : undefined}
          aria-disabled={busy ? 'true' : undefined}
          aria-describedby={text ? 'v3-settings-push-help' : undefined}
          onClick={onClick}
          onFocus={() => { buttonFocusedRef.current = true }}
          onBlur={() => { buttonFocusedRef.current = false }}
        >
          {BUSY_LABEL[busy] ?? (active ? 'Desativar neste aparelho' : 'Ativar neste aparelho')}
        </Button>
      ) : null}
    </div>
  )
}
