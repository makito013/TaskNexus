import Button from '../../components/Button/Button.jsx'
import { DialogIcon } from '../../components/Dialog/Dialog.jsx'
import { formatIn } from './automationModel.js'
import { describeSaveRefusal } from './runErrors.js'
import { formatServerWhen, serverNow } from './serverClock.js'
import { useServerClock } from './useServerClock.js'

const SAMPLE_SHOWN = 10

function DstNote({ dst, at }) {
  if (dst === 'gap') {
    return (
      <span className="v3-auto-preview__dst v3-type-caption">
        <DialogIcon name="alert" size={12} />
        {` ajustado (${at || 'a hora marcada'} não existe neste dia)`}
      </span>
    )
  }
  if (dst === 'fold') {
    return (
      <span className="v3-auto-preview__dst v3-type-caption">
        <DialogIcon name="alert" size={12} />
        {' acontece duas vezes neste dia; dispara na primeira'}
      </span>
    )
  }
  return null
}

// What a `before_due` rule watches right now: how many cards enter, a sample (title already cut by the server) and the ones
// whose due date it cannot read.
//   projectName(key): the name of a card's project (lot 3.5: a rule without a filter lists cards of every project).
function CardsBlock({ cards, now, projectName }) {
  const shown = cards.sample.slice(0, SAMPLE_SHOWN)
  // The project of each line only when the rule has no filter (`projectName` given): a card without one stays as before.
  const showProject = Boolean(projectName)
  const more = Math.max(0, cards.count - shown.length)
  return (
    <div className="v3-auto-preview__cards">
      <h4 className="v3-type-label">Cards que entram agora</h4>
      <p className="v3-type-body-sm">{cards.count === 1 ? '1 card entra agora.' : `${cards.count} cards entram agora.`}</p>
      {shown.length > 0 ? (
        <ul className="v3-auto-preview__list" aria-label="Cards que entram agora">
          {shown.map((card) => (
            <li key={card.id} className="v3-type-body-sm">
              <span className="v3-auto-preview__card">{`#${card.id} · ${card.title}`}</span>
              {showProject && card.project_ref ? <span className="v3-auto-preview__project">{` · Projeto ${projectName?.(card.project_ref) || card.project_ref}`}</span> : null}
              {card.fire_at <= now ? ' · já passou, não dispara.' : ` · dispara ${formatServerWhen(card.fire_at, { iso: card.local })}`}
            </li>
          ))}
        </ul>
      ) : null}
      {more > 0 ? <p className="v3-type-caption v3-auto-muted">{`e mais ${more}`}</p> : null}
      {cards.invalid_due_dates > 0 ? (
        <p className="v3-type-caption">
          {cards.invalid_due_dates === 1
            ? '1 card tem prazo em formato que não entendo e fica de fora.'
            : `${cards.invalid_due_dates} cards têm prazo em formato que não entendo e ficam de fora.`}
        </p>
      ) : null}
      <p className="v3-type-caption v3-auto-muted">A lista muda quando prazos e colunas mudam. Esta é só a prévia de agora.</p>
    </div>
  )
}

// "Próximos disparos" (h3) inside the card: the next instants of the rule, in the zone of the server, with the daylight-saving
// days said in words. `preview` is useSchedulePreview.js; `kind` the kind of the rule; `at` the hour typed (for the "02:30 não
// existe" note); `onFixZone` opens the panel of the zone. Not a live region: the only `alert` is the network error.
//   allProjects: the rule has no filter (each card line names its project); projectName(key) names it from the registry.
export default function SchedulePreview({ preview, kind, at = '', onFixZone = null, allProjects = false, projectName = null }) {
  useServerClock(true)
  const now = serverNow()
  const data = preview.data
  const noZone = Boolean(data?.problems?.some((problem) => problem.code === 'timezone_unavailable'))
  let body
  if (preview.status === 'incomplete' || preview.status === 'idle') {
    body = <p className="v3-type-body-sm v3-auto-muted">Complete os campos para ver os próximos disparos.</p>
  } else if (preview.status === 'refused') {
    body = <p className="v3-type-body-sm">{describeSaveRefusal(preview.refusal ?? {}).message}</p>
  } else if (preview.status === 'failed' && !data) {
    body = (
      <div role="alert">
        <p className="v3-type-body-sm">Não consegui calcular a prévia.</p>
        <Button variant="text" size="sm" className="v3-auto-touch" onClick={preview.retry}>Tentar de novo</Button>
      </div>
    )
  } else if (noZone) {
    body = (
      <div className="v3-callout v3-callout--warn">
        <DialogIcon name="alert" />
        <p>
          Sem prévia: o fuso do servidor não está disponível.
          {onFixZone ? <> <Button variant="text" size="sm" className="v3-auto-touch" onClick={onFixZone}>Corrigir fuso</Button></> : null}
        </p>
      </div>
    )
  } else if (!data) {
    body = <p className="v3-type-body-sm v3-auto-muted">Calculando…</p>
  } else {
    body = (
      <>
        {data.next.length === 0 ? (
          <p className="v3-type-body-sm">{kind === 'before_due' ? 'Nenhum card casa com a regra agora.' : 'Nenhum disparo pela frente.'}</p>
        ) : (
          <ol className="v3-auto-preview__list" aria-label="Próximos disparos">
            {data.next.map((item) => (
              <li key={item.at} className="v3-type-body-sm">
                {formatServerWhen(item.at, { iso: item.local, withYear: true })}
                {item.dst === 'normal' || !item.dst ? ` · ${formatIn(item.at, now)}` : ''}
                <DstNote dst={item.dst} at={at} />
              </li>
            ))}
          </ol>
        )}
        {data.cards ? <CardsBlock cards={data.cards} now={now} projectName={allProjects ? (projectName ?? ((key) => key)) : null} /> : null}
        {preview.status === 'failed' ? (
          <p className="v3-type-caption" role="alert">
            Não consegui calcular a prévia. <Button variant="text" size="sm" className="v3-auto-touch" onClick={preview.retry}>Tentar de novo</Button>
          </p>
        ) : null}
      </>
    )
  }
  return (
    <section className="v3-auto-preview" aria-labelledby="v3-auto-preview-title" aria-busy={preview.status === 'loading' ? 'true' : undefined}>
      <h3 id="v3-auto-preview-title" className="v3-type-label">Próximos disparos</h3>
      <div className={preview.status === 'loading' && data ? 'v3-auto-preview__dim' : undefined}>
        {preview.status === 'loading' && data ? <p className="v3-type-caption v3-auto-muted">Calculando…</p> : null}
        {body}
      </div>
    </section>
  )
}
