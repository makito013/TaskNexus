import Button from '../../components/Button/Button.jsx'
import { interruptLabel } from './chatLabels.js'

function StopIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
      <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  )
}

// "Interromper", the same button in the header and in the composer. The count is how many waiting messages the
// click discards: a chip beside the label from 1280, a dot over the corner of the icon below (the stylesheet
// decides; the aria-label carries the number in both).
//   interrupting   the click was made and the turn has not ended: the button waits, it does not repeat the request
//   queueCount     messages waiting behind the turn
//   showKey        the `Esc` hint beside the label (hidden below 1280 by the stylesheet)
export default function StopButton({ interrupting = false, queueCount = 0, showKey = false, size, className = '', onInterrupt }) {
  return (
    <Button
      size={size}
      className={`v3-chat-stop ${className}`.trim()}
      aria-label={interruptLabel({ interrupting, queueCount })}
      aria-busy={interrupting ? 'true' : undefined}
      aria-disabled={interrupting ? 'true' : undefined}
      onClick={() => !interrupting && onInterrupt()}
    >
      <StopIcon />
      <span className="v3-chat-stop__label">{interrupting ? 'Interrompendo…' : 'Interromper'}</span>
      {queueCount > 0 && !interrupting ? <span className="v3-chat-stop__count" aria-hidden="true">{queueCount}</span> : null}
      {showKey && !interrupting ? <kbd className="v3-chat-kbd">Esc</kbd> : null}
    </Button>
  )
}
