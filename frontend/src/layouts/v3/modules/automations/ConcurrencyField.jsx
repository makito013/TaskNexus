import { concurrencyLimits } from './editorModel.js'

// The card "Execuções simultâneas": how many runs of this automation may be open at once. Empty is no limit of its own;
// the server ceiling applies to all automations together either way.
export default function ConcurrencyField({ value, capabilities, error, onChange }) {
  const { min, max } = concurrencyLimits(capabilities)
  // A limit saved before the server ceiling was lowered: said before the person tries to save.
  const aboveCeiling = Number(value) > max
  const help = aboveCeiling
    ? `O teto do servidor hoje é ${max}, e é ele que vale. Para salvar, use de ${min} a ${max} ou deixe vazio.`
    : 'Vazio: esta automação não tem limite próprio.'
  return (
    <section className="v3-auto-card" aria-label="Execuções simultâneas">
      <h2 className="v3-type-label">Execuções simultâneas</h2>
      <div className="v3-field">
        <label className="v3-field__label" htmlFor="v3-auto-f-concurrency">Máximo ao mesmo tempo</label>
        <div className="v3-auto-inline-actions">
          <input
            id="v3-auto-f-concurrency"
            className="v3-input"
            inputMode="numeric"
            value={value}
            aria-invalid={error ? 'true' : undefined}
            aria-describedby="v3-auto-concurrency-help"
            onChange={(event) => onChange(event.target.value.trim())}
          />
          <span className="v3-type-body-sm">execuções</span>
        </div>
        <span id="v3-auto-concurrency-help" className={error ? 'v3-msg v3-msg--err' : 'v3-field__help'}>
          {error ?? help}
        </span>
      </div>
      <p className="v3-type-caption v3-auto-muted">
        O servidor roda no máximo {max} execuções ao mesmo tempo, somando todas as automações. As que passarem do limite
        esperam na fila.
      </p>
      <p className="v3-type-caption v3-auto-muted">
        Em automação com card: uma execução que está esperando não ocupa vaga, e outro card pode abrir na mesma pasta com o
        trabalho do primeiro pela metade.
      </p>
    </section>
  )
}
