import { useState } from 'react'
import { summarizeTool } from '../../../../../utils/toolSummaries.js'
import Button from '../../../components/Button/Button.jsx'
import { SPAWNING_TOOLS } from '../../../../../utils/chatEvents.js'
import { useFileLinks } from '../../viewer/FileLinkScope.jsx'
import { useSubagentLinks } from '../subagentLinks.js'
import '../ChatLeaf.css'

// One tool of the conversation as a foldable chip (Designer 4.3): every tool the agent used appears,
// with or without an approval card. The state is TEXT (the colour only helps). The input, the command
// and the result are plain text nodes, never markup. They are built when the chip is first opened and then kept: a long
// conversation has hundreds of closed chips, and what they hold is most of its text (card 423).
//   tool: { id, name, input, status: running | waiting | done | failed | denied | cancelled, result }
const STATE_TEXT = {
  running: 'em execução',
  waiting: 'aguardando você',
  done: 'feito',
  failed: 'falhou',
  denied: 'negado',
  cancelled: 'cancelado',
}
// The Agent/Task tool of the main agent with a known sub-agent says how the SUB-AGENT stands (its tool result is
// immediate for one in the background), and offers its detail.
const SUBAGENT_STATE = {
  running: ['em execução', 'neutral'],
  completed: ['feito', 'ok'],
  failed: ['falhou', 'danger'],
  stopped: ['parado', 'neutral'],
  unresponsive: ['sem resposta', 'neutral'],
}
const STATE_TONE = {
  running: 'neutral',
  waiting: 'fin',
  done: 'ok',
  failed: 'danger',
  denied: 'danger-outline',
  cancelled: 'neutral',
}

function ToolIcon({ name }) {
  const path = (() => {
    if (name === 'Bash' || name === 'PowerShell') return <path d="M4 5.5l4 4.5-4 4.5M10.5 14.5H16" />
    if (name === 'Edit' || name === 'MultiEdit' || name === 'Write') return <path d="M4 16l1-4 8.5-8.5 3 3L8 15zM12 5l3 3" />
    if (name === 'Read') return <path d="M5 3.5h7l3 3v10H5zM12 3.5v3h3" />
    if (name === 'Grep' || name === 'Glob' || name === 'WebSearch' || name === 'WebFetch') {
      return <><circle cx="9" cy="9" r="5" /><path d="M13 13l3.5 3.5" /></>
    }
    return <path d="M10 3.5v3M10 13.5v3M3.5 10h3M13.5 10h3M5.5 5.5l2 2M12.5 12.5l2 2M14.5 5.5l-2 2M7.5 12.5l-2 2" />
  })()
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className="v3-chat-chip__icon">
      {path}
    </svg>
  )
}

export default function ToolChip({ tool }) {
  const fileLinks = useFileLinks()
  const subagentLinks = useSubagentLinks()
  const [opened, setOpened] = useState(false)
  const subagent = subagentLinks && SPAWNING_TOOLS.has(tool.name) ? subagentLinks.byId[tool.id] ?? null : null
  const summary = summarizeTool(tool.name, tool.input)
  const [subagentText, subagentTone] = subagent ? SUBAGENT_STATE[subagent.status] ?? SUBAGENT_STATE.running : []
  const status = subagent ? (subagent.status === 'running' ? 'running' : tool.status) : tool.status
  const stateText = subagentText ?? STATE_TEXT[tool.status] ?? STATE_TEXT.running
  const tone = subagentTone ?? STATE_TONE[tool.status] ?? 'neutral'
  const result = tool.result

  const chip = (
    <details
      className={`v3-chat-chip v3-chat-chip--${status}`}
      data-tool-id={tool.id}
      onToggle={(event) => { if (event.currentTarget.open) setOpened(true) }}
    >
      <summary className="v3-chat-chip__summary">
        <span className="v3-chat-chip__chevron" aria-hidden="true" />
        <ToolIcon name={tool.name} />
        <span className="v3-chat-chip__label">{summary.label}</span>
        <span className="v3-chat-sr-only">, </span>
        <span className={`v3-chat-chip__state v3-chat-chip__state--${tone}`}>
          {status === 'running' ? <span className="v3-chat-chip__spinner" aria-hidden="true" /> : null}
          {stateText}
        </span>
      </summary>
      {opened ? (
        <div className="v3-chat-chip__detail">
          {/* Outside the <summary> (an interactive element inside it would nest buttons). Read / Edit / Write only: the
              server answers for a path outside the project (its message comes up as a toast). */}
          {fileLinks && summary.file ? (
            <div className="v3-chat-chip__actions">
              <Button
                variant="text"
                size="sm"
                aria-label={`Abrir ${summary.file} no visualizador`}
                onClick={() => fileLinks.openPath(summary.file)}
              >
                Abrir arquivo
              </Button>
            </div>
          ) : null}
          <p className="v3-type-eyebrow v3-chat-chip__eyebrow">ENTRADA</p>
          <pre className="v3-chat-chip__block v3-type-mono-sm">{summary.detail || 'Sem entrada.'}</pre>
          {result ? (
            <>
              <p className="v3-type-eyebrow v3-chat-chip__eyebrow">RESULTADO</p>
              <pre className="v3-chat-chip__block v3-type-mono-sm">{result.content || result.summary || 'Sem resultado.'}</pre>
              {result.truncated ? <p className="v3-type-caption v3-chat-chip__note">Resultado resumido pelo chat.</p> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </details>
  )
  if (!subagent) return chip
  // Beside the <details>, never inside its <summary> (a button there would nest interactive elements).
  return (
    <div className="v3-chat-chip-row">
      {chip}
      <button
        type="button"
        className="v3-chat-link-button v3-chat-chip-row__link"
        data-subagent-link={tool.id}
        onClick={(event) => subagentLinks.open(tool.id, event.currentTarget)}
      >
        Ver subagente
      </button>
    </div>
  )
}
