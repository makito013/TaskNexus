import { copyTextToClipboard } from '../../../../utils/clipboard.js'
import {
  CARD_TIPO_LABELS,
  CARD_PRIORIDADE_LABELS,
  formatCardId,
  formatPrazo,
  isPrazoAtrasado,
} from '../../../../utils/cardMeta.js'
import { countPendingQuestions } from '../../../../utils/cardQuestions.js'
import Chip from '../../components/Chip/Chip.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import { placeOf } from './boardScope.js'
import CardSignals, { questionsText, runText } from './CardSignals.jsx'
import PriorityBars from './PriorityBars.jsx'

const BADGE_KIND = { bug: 'bug', hotfix: 'hotfix', historia: 'story' }

// Two letters for the person or agent that last touched the card
// ("bruno" -> BR, "agente:claude" -> CL), as the V2 does.
export function avatarInitials(updatedBy) {
  if (!updatedBy || updatedBy === 'bruno') return 'BR'
  const id = updatedBy.startsWith('agente:') ? updatedBy.slice('agente:'.length) : updatedBy
  return (id || '?').slice(0, 2).toUpperCase()
}

const AUTOMATION_STAMP = 'automation:'
export const isAutomationStamp = (updatedBy) => typeof updatedBy === 'string' && updatedBy.startsWith(AUTOMATION_STAMP)

// "Última alteração feita por uma automação (execução 1a2b3c4d…)": the run id is cut to 8 characters, never shown whole.
function automationTitle(updatedBy) {
  const runId = updatedBy.slice(AUTOMATION_STAMP.length).slice(0, 8)
  return runId ? `Última alteração feita por uma automação (execução ${runId}…)` : 'Última alteração feita por uma automação'
}

// The description as one line of plain text for the face: the Markdown marks
// are dropped, never rendered (the face shows no HTML at all).
export function plainDescription(markdown) {
  return String(markdown || '')
    .replace(/```[a-z0-9]*\n?/gi, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

// A press on the face opens the card, except on the controls that have their own meaning (a select, a link,
// the copy button and whatever carries [data-card-control]).
const OWN_CONTROLS = 'select, a, input, textarea, label, [data-card-control]'

// The face of a card in a column. With `onOpen` the title is the button that opens the card, and so is a
// press anywhere else on the face (a keyboard reaches it through the title); without it the title is text.
// The controls are the one that copies the number and, when the column hands it over, the
// "Mover" select in the foot (`moveSelect`, an element: the face does not know how to move).
//   onOpen(card, element)   isRecentDrop()  a press up to 300 ms after a drop belongs to the drag
export default function BoardCardFace({ card, registry, doneSlug, hideProject = false, moveSelect = null, onOpen = null, isRecentDrop = () => false, today = new Date() }) {
  const toast = useToast()
  const place = placeOf(card.projeto_id, registry)
  const pending = countPendingQuestions(card.questions)
  const overdue = isPrazoAtrasado(card.prazo, card.status, doneSlug, today)
  const description = plainDescription(card.descricao)
  const automated = isAutomationStamp(card.ultima_atualizacao_por)

  const copyId = async () => {
    const ok = await copyTextToClipboard(String(card.id))
    toast.push(ok ? { text: 'Copiado.' } : { text: 'Não consegui copiar.', kind: 'error' })
  }

  const run = card.last_run
  const summary = [
    pending > 0 ? `${questionsText(pending)} sem resposta` : null,
    run ? runText(run) : null,
    card.prioridade ? `Prioridade ${CARD_PRIORIDADE_LABELS[card.prioridade]}` : null,
    card.prazo ? `prazo ${formatPrazo(card.prazo, today)}${overdue ? ', atrasado' : ''}` : null,
    automated ? 'Última alteração: automação' : null,
  ].filter(Boolean).join(', ')
  const summaryId = `board-card-${card.id}-summary`

  const handleOpen = (event) => {
    if (!onOpen || event.target.closest(OWN_CONTROLS) || isRecentDrop()) return
    onOpen(card, event.currentTarget.querySelector('[data-card-open]'))
  }

  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-ups, jsx-a11y/no-noninteractive-element-interactions
    <article
      className={`v3-board-card${onOpen ? ' v3-board-card--openable' : ''}${pending > 0 ? ' v3-board-card--pending' : ''}`}
      aria-labelledby={`board-card-${card.id}-title`}
      aria-describedby={summary ? summaryId : undefined}
      onClick={handleOpen}
    >
      <CardSignals pending={pending} run={run} cardStatus={card.status} doneSlug={doneSlug} />
      <div className="v3-board-card__meta">
        <button
          type="button"
          data-card-control
          className="v3-board-card__id v3-type-mono-sm"
          aria-label={`Copiar número do card ${card.id}`}
          title={`Copiar número do card ${card.id}`}
          onClick={copyId}
        >
          {formatCardId(card.id)}
        </button>
        <Chip tone="neutral">{place.workspace}</Chip>
        {place.project && place.project !== place.workspace && !hideProject && <Chip tone="neutral">{place.project}</Chip>}
        <PriorityBars prioridade={card.prioridade} />
        {card.tipo && CARD_TIPO_LABELS[card.tipo] && (
          <Chip tone="badge" kind={BADGE_KIND[card.tipo]}>{CARD_TIPO_LABELS[card.tipo]}</Chip>
        )}
      </div>

      <h4 id={`board-card-${card.id}-title`} className="v3-board-card__title v3-type-body">
        {onOpen ? (
          <button type="button" className="v3-board-card__open" data-card-open={card.id}>{card.titulo}</button>
        ) : card.titulo}
      </h4>
      {description && <p className="v3-board-card__description v3-type-body-sm">{description}</p>}
      {summary && <span id={summaryId} className="v3-board-card__summary">{summary}</span>}

      <div className="v3-board-card__foot">
        {automated ? (
          <span
            className="v3-board-card__avatar v3-board-card__avatar--automation v3-type-mono-sm"
            title={automationTitle(card.ultima_atualizacao_por)}
            role="img"
            aria-label="Última alteração: automação"
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
              <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" fill="currentColor" />
            </svg>
          </span>
        ) : (
          <span
            className="v3-board-card__avatar v3-type-mono-sm"
            title={card.ultima_atualizacao_por || 'bruno'}
            aria-hidden="true"
          >
            {avatarInitials(card.ultima_atualizacao_por)}
          </span>
        )}
        {card.prazo && (
          <span
            className={`v3-board-card__due v3-type-mono-sm${overdue ? ' v3-board-card__due--overdue' : ''}`}
            aria-label={`Prazo ${formatPrazo(card.prazo, today)}${overdue ? ', atrasado' : ''}`}
          >
            {overdue && (
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" className="v3-board-card__clock">
                <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.6" />
                <path d="M8 4.5V8l2.5 1.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              </svg>
            )}
            {formatPrazo(card.prazo, today)}
          </span>
        )}
        {moveSelect}
      </div>
    </article>
  )
}
