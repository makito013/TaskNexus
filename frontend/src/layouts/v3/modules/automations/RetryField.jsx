import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { retryLimits } from './editorModel.js'

// The card "Tentar de novo se falhar": how many extra attempts a passing error earns. The range is the server's.
export default function RetryField({ value, kind, capabilities, error, onChange, hasCard = true }) {
  const limits = retryLimits(capabilities)
  const count = Number(value)
  const valid = value !== '' && Number.isInteger(count) && count >= limits.min && count <= limits.max
  // Only claude goes on in the same chat and waits for its usage limit: the other engines start over.
  const resumes = kind === 'claude'
  const attempts = `Até ${count + 1} tentativas no total.`
  let help = `${!valid ? '' : count === 0 ? 'Não tenta de novo.' : attempts} Use ${limits.min} para desligar.`.trim()
  if (resumes) {
    const off = `Use ${limits.min} para não repetir depois de erro.`
    if (!valid) help = off
    else if (count === 0) help = 'Não tenta de novo depois de um erro. Se o limite de uso acabar, espera e continua.'
    else help = `${attempts} ${off}`
  }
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
          {error ?? help}
        </span>
      </div>
      <p className="v3-type-caption v3-auto-muted">
        {resumes
          ? 'Se o limite de uso do Claude acabar e ele informar quando volta, a execução espera (até 8 dias) e continua sozinha, sem gastar tentativa, mesmo com 0. Outros erros passageiros (processo que caiu, por exemplo) tentam de novo no mesmo chat, quando dá para retomar.'
          : 'Só erros passageiros (limite de uso, processo que caiu) esperam e tentam de novo, num chat novo, com o mesmo comando.'}
        {' '}Esperas: 1, 5, 15 e 60 min, depois 60 min. Cancelamento, tempo máximo e comando que não existe nunca tentam de novo.
      </p>
      {hasCard ? null : (
        <p className="v3-type-caption v3-auto-muted">
          {resumes
            ? 'Enquanto uma execução espera, o próximo disparo é pulado (execução anterior ainda ativa). A espera pelo limite pode durar dias.'
            : 'Enquanto uma execução espera para tentar de novo, o próximo disparo é pulado (execução anterior ainda ativa).'}
        </p>
      )}
      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <p>
          {kind === 'terminal' ? 'O terminal roda o comando inteiro de novo quando ele termina com erro. Se ele não puder rodar duas vezes, use 0.' : null}
          {resumes ? 'Continuar o chat mantém o contexto, mas também consome uso. O que já foi feito não é desfeito. Se não der para retomar, segue em um chat novo, com o comando original.' : null}
          {kind !== 'terminal' && !resumes ? 'Cada tentativa recomeça do zero. O que a tentativa anterior já fez não é desfeito.' : null}
        </p>
      </div>
    </section>
  )
}
