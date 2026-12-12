import { DialogIcon } from '../../components/Dialog/Dialog.jsx'

const FALLBACK_CHAIN = { max_depth: 3, max_fires_per_hour: 3, queue_max: 20, event_delay_seconds: 5 }

// The card "Quando dispara" of an automation that fires by itself: the switch (the only control that turns the
// automatic firing on), what it does with a card, and the limit of the attribution that nobody may miss. The numbers
// are the server's (`limits.chain`); the words are ours. A "Rodar agora" automation has no such card.
//   enabled / onEnabledChange: the switch; projectName: the workspace of the fixed project (or null)
export default function TriggerCard({ capabilities, enabled, onEnabledChange, projectName = null }) {
  const chain = { ...FALLBACK_CHAIN, ...(capabilities?.limits?.chain ?? {}) }
  return (
    <section className="v3-auto-card v3-auto-trigger" aria-labelledby="v3-auto-trigger-title" id="v3-auto-f-trigger">
      <h2 id="v3-auto-trigger-title" className="v3-type-label">Quando dispara</h2>

      <div className="v3-auto-trigger__switch">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-describedby="v3-auto-trigger-switch-help"
          className="v3-auto-switch"
          onClick={() => onEnabledChange(!enabled)}
        >
          <span className="v3-auto-switch__track" aria-hidden="true"><span className="v3-auto-switch__thumb" /></span>
          <span className="v3-type-body-sm">{enabled ? 'Ligada' : 'Desligada'}</span>
        </button>
        <span id="v3-auto-trigger-switch-help" className="v3-type-caption v3-auto-muted">
          {enabled
            ? 'Ligada. Dispara a cada card que casar, a partir de agora.'
            : 'Desligada. Ligue para começar a disparar sozinha. Cards que já estão na coluna não disparam.'}
        </span>
      </div>

      <p className="v3-type-body-sm">
        {projectName
          ? `Dispara para cards do projeto ${projectName}. Cards de outros projetos e subcards não disparam.`
          : 'Dispara para cards do projeto da pasta escolhida. Cards de outros projetos e subcards não disparam.'}
      </p>
      <p className="v3-type-body-sm">
        {`Espera ${chain.event_delay_seconds} segundos antes de abrir o chat e confere o card de novo. Se ele já saiu da coluna, a execução é pulada.`}
      </p>

      <div className="v3-callout v3-callout--warn" role="note">
        <DialogIcon name="alert" />
        <p>
          Só dá para saber que um card foi movido por uma automação quando foi o Claude (dentro do chat) ou o “Mover card” do
          ao finalizar. Se um comando do codex, do terminal ou um script mover cards, o limite de {chain.max_fires_per_hour} por hora
          é a única proteção.
        </p>
      </div>
      <p className="v3-type-body-sm">Mudanças feitas com o servidor desligado não disparam depois.</p>

      <details className="v3-auto-trigger__more">
        <summary className="v3-type-body-sm v3-auto-touch">Como o disparo é protegido</summary>
        <ul className="v3-type-body-sm">
          <li>Um card tem no máximo uma execução desta automação por vez.</li>
          <li>{`Cadeia: no máximo ${chain.max_depth} automações seguidas e ${chain.max_fires_per_hour} disparos por hora por card.`}</li>
          <li>{`Cada automação guarda até ${chain.queue_max} execuções esperando; passou disso, a nova é pulada.`}</li>
        </ul>
      </details>
    </section>
  )
}
