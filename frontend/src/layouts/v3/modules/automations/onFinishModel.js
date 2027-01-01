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

// `config` is the `on_finish` of the run's snapshot ({ notify?, move_to_column?, custom? }); `columnLabel(slug)` names a column.
export function onFinishRows(run, config, columnLabel = (slug) => slug) {
  if (!config || (!config.notify && !config.move_to_column && !config.custom)) return []
  const ended = ENDED.includes(run.status)
  const wasSkipped = run.status === 'skipped'
  const rows = []
  const failedStep = hasWarning(run, 'on_finish_failed')
  const mainOk = run.main_outcome ? run.main_outcome === 'succeeded' || run.main_outcome === 'succeeded_with_warnings' : ENDED_OK.includes(run.status)

  if (config.notify) {
    let value = 'ainda não'
    if (hasWarning(run, 'notify_unavailable')) value = 'não havia aparelho para receber o aviso'
    else if (run.status === 'cancelled') value = 'não se aplica (cancelada por você)'
    else if (wasSkipped) value = 'não se aplica (a execução foi pulada)'
    else if (ended) value = 'feito'
    rows.push({ label: 'Avisar', value })
  }

  if (config.move_to_column) {
    const skipped = hasWarning(run, 'move_skipped')
    let value = 'ainda não'
    if (skipped) value = `pulado${MOVE_REASONS[skipped.reason] ? `: ${MOVE_REASONS[skipped.reason]}` : ''}`
    else if (ended && ENDED_OK.includes(run.status) && !failedStep) value = `movido para ${columnLabel(config.move_to_column)}`
    else if (wasSkipped) value = 'não rodou (a execução foi pulada)'
    else if (ended) value = 'não rodou (a execução não terminou bem)'
    rows.push({ label: 'Mover o card', value })
  }

  if (config.custom) {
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
