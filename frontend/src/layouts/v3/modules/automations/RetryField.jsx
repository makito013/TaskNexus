import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { retryLimits } from './editorModel.js'

// The card "Tentar de novo se falhar": how many extra attempts a passing error earns. The range is the server's.
export default function RetryField({ value, kind, capabilities, error, onChange, hasCard = true }) {
  const limits = retryLimits(capabilities)
  const count = Number(value)
  const valid = value !== '' && Number.isInteger(count) && count >= limits.min && count <= limits.max
  const summary = !valid ? null : count === 0 ? 'Não tenta de novo.' : `Até ${count + 1} tentativas no total.`
  return (
    <section className="v3-auto-card" aria-label="Tentar de novo se falhar">
      <h2 className="v3-type-label">Tentar de novo se falhar</h2>
      <div className="v3-field">
        <label className="v3-field__label" htmlFor="v3-auto-f-retry">Tentativas extras</label>
        <div className="v3-auto-inline-actions">
          <input
            id="v3-auto-f-retry"
            className="v3-input"
            inputMode="numeric"
            value={value}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby="v3-auto-retry-help"
            onChange={(event) => onChange(event.target.value.trim())}
          />
          <span className="v3-type-body-sm">vezes</span>
        </div>
        <span id="v3-auto-retry-help" className={error ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
          {error ?? `${summary ?? ''} Use ${limits.min} para desligar.`.trim()}
        </span>
      </div>
      <p className="v3-type-caption v3-auto-muted">
        Só erros passageiros (limite de uso, processo que caiu) esperam e tentam de novo, num chat novo, com o mesmo comando.
        Esperas: 1, 5, 15 e 60 min, depois 60 min. Cancelamento, tempo máximo e comando que não existe nunca tentam de novo.
      </p>
      {hasCard ? null : (
        <p className="v3-type-caption v3-auto-muted">Enquanto uma execução espera para tentar de novo, o próximo disparo é pulado (execução anterior ainda ativa).</p>
      )}
      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <p>
          {kind === 'terminal'
            ? 'O terminal roda o comando inteiro de novo quando ele termina com erro. Se ele não puder rodar duas vezes, use 0.'
            : 'Cada tentativa recomeça do zero. O que a tentativa anterior já fez não é desfeito.'}
        </p>
      </div>
    </section>
  )
}
