import Button from '../../components/Button/Button.jsx'
import Panel from '../../components/Panel/Panel.jsx'

const SKELETON_CARDS = 6

// States shared by the two levels of Projetos (the Workspaces home and the workspace screen).
export function LoadingState() {
  return (
    <div role="status" aria-busy="true">
      <span className="v3-projects__sr-only">Carregando projetos e agentes…</span>
      <div className="v3-workspace__head v3-projects__loading-head">
        <span className="v3-workspace__dot v3-workspace__dot--muted" aria-hidden="true" />
        <h2 className="v3-workspace__name v3-type-title-sm">Carregando projetos…</h2>
      </div>
      <div className="v3-projects__cards" aria-hidden="true">
        {Array.from({ length: SKELETON_CARDS }, (_, index) => (
          <div key={index} className="v3-skeleton">
            <i className="v3-skeleton__bar v3-skeleton__bar--wide" />
            <i className="v3-skeleton__bar" />
            <i className="v3-skeleton__bar v3-skeleton__bar--short" />
          </div>
        ))}
      </div>
    </div>
  )
}

export function TotalFailure({ error, onRetry }) {
  return (
    <div className="v3-state-box v3-state-box--error" role="alert">
      <h2 className="v3-type-title-md v3-state-box__title">Não foi possível carregar o cadastro de projetos</h2>
      <p className="v3-type-body v3-state-box__text">
        Sem o cadastro não dá para agrupar os agentes por workspace e projeto. Nada foi alterado.
      </p>
      <span className="v3-projects__code v3-type-mono-sm">GET /api/workspaces → {error?.status ?? 'sem resposta'}</span>
      <Button variant="secondary" onClick={onRetry}>Tentar de novo</Button>
    </div>
  )
}

export function PartialNotices({ errors, liveAvailable }) {
  return (
    <>
      {!liveAvailable && (
        <Panel notice="fin" role="alert">
          <b>Estado ao vivo indisponível.</b> Não consegui ler as sessões ativas. Mostrando só o que está salvo;
          &quot;rodando&quot; e &quot;parado&quot; não aparecem até o próximo tick.
        </Panel>
      )}
      {errors.persisted && (
        <Panel notice="fin" role="status">
          <b>Sessões salvas indisponíveis.</b> Não consegui ler as sessões salvas; &quot;precisa de você&quot; pode estar
          desatualizado até o próximo tick.
        </Panel>
      )}
      {errors.agents && (
        <Panel notice="fin" role="status">Não consegui ler os agentes. Os nomes aparecem como o id de cada um.</Panel>
      )}
    </>
  )
}
