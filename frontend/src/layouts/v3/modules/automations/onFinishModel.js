// What the final step of a run did, as the rows of the block "Ao finalizar" of the detail: [{ label, value }]. Only the
// steps the run had are listed. The server tells the state of the final step (`on_finish_state`) and the warnings of
// what did not happen; the rest is read from the end of the run. The custom step was removed (card 411): it shows only
// in the history of older runs. No I/O.

const ENDED_OK = ['succeeded', 'succeeded_with_warnings']
const ENDED = [...ENDED_OK, 'failed', 'cancelled', 'interrupted', 'skipped']

const hasWarning = (run, code) => (run.warnings ?? []).find((warning) => warning?.code === code) ?? null
const MOVE_REASONS = {
  not_in_column: 'o card já tinha saído da coluna',
  card_gone: 'o card foi removido',
  column_gone: 'a coluna de destino não existe mais',
  user_cancelled: 'a execução foi cancelada',
  step_failed: 'um passo anterior falhou',
}

// A move skipped for these reasons leaves the card somewhere the automation does not know.
const CARD_ELSEWHERE = ['not_in_column', 'card_gone']

// `config` is the `on_finish` of the run's snapshot ({ notify?, move_to_column?, move_by_questions?, move_on_failure?,
// custom? }); `columnLabel(slug)` names a column. `run.card_column` is the last column the automation left the card in,
// so it is only told once the run is over; without it (an older run) the rows read as they did before it existed.
export function onFinishRows(run, config, columnLabel = (slug) => slug) {
  const ended = ENDED.includes(run.status)
  const skipped = hasWarning(run, 'move_skipped')
  const leftIn = ended && run.card_column && !CARD_ELSEWHERE.includes(skipped?.reason) ? run.card_column : null
  const moves = Boolean(config?.move_to_column || config?.move_by_questions || config?.move_on_failure)
  if (!leftIn && !moves && !config?.notify && !config?.custom) return []
  const wasSkipped = run.status === 'skipped'
  const rows = []
  const failedStep = hasWarning(run, 'on_finish_failed')
  const mainOk = run.main_outcome ? run.main_outcome === 'succeeded' || run.main_outcome === 'succeeded_with_warnings' : ENDED_OK.includes(run.status)

  if (config?.notify) {
    let value = 'ainda não'
    if (hasWarning(run, 'notify_unavailable')) value = 'não havia aparelho para receber o aviso'
    else if (run.status === 'cancelled') value = 'não se aplica (cancelada por você)'
    else if (wasSkipped) value = 'não se aplica (a execução foi pulada)'
    else if (ended) value = 'feito'
    rows.push({ label: 'Avisar', value })
  }

  // When the column is known, the row below says it better than "movido para" of the configuration. A final step that
  // failed only keeps this row when the card is not in one of its destinations (a recovered end moves it anyway).
  const arrived = Boolean(leftIn) && [
    config?.move_to_column, config?.move_by_questions?.open, config?.move_by_questions?.none, config?.move_on_failure,
  ].includes(leftIn)
  if (moves && (skipped || !leftIn || (failedStep && !arrived))) {
    let value = 'ainda não'
    if (skipped) value = `pulado${MOVE_REASONS[skipped.reason] ? `: ${MOVE_REASONS[skipped.reason]}` : ''}`
    else if (config.move_to_column && ENDED_OK.includes(run.status) && !failedStep) value = `movido para ${columnLabel(config.move_to_column)}`
    else if (wasSkipped) value = 'não rodou (a execução foi pulada)'
    else if (ended && !config.move_to_column) value = 'não moveu'
    else if (ended) value = 'não rodou (a execução não terminou bem)'
    rows.push({ label: 'Mover o card', value })
  }
  if (leftIn) rows.push({ label: 'Card deixado em', value: columnLabel(leftIn) })

  if (config?.custom) {
    let value = 'ainda não'
    if (run.on_finish_state === 'running') value = 'rodando'
    else if (hasWarning(run, 'on_finish_interrupted')) value = 'interrompido pelo reinício do servidor'
    else if (failedStep) value = 'falhou'
    // A run queued before the step was removed ends without any final step.
    else if (ended && ENDED_OK.includes(run.status) && !run.on_finish_state) value = 'não rodou (o passo foi removido)'
    else if (ended && ENDED_OK.includes(run.status) && mainOk) value = 'terminou'
    else if (wasSkipped) value = 'não rodou (a execução foi pulada)'
    else if (ended) value = 'não rodou (a execução não terminou bem)'
    rows.push({ label: 'Comando personalizado', value })
  }
  return rows
}

// The line under a running run whose main work is over and whose final step is going.
export const finalStepRunning = (run) => run.status === 'running' && run.on_finish_state === 'running'
