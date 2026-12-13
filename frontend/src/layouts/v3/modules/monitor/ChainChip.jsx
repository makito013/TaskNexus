// "Cadeia 2 de 3": the place of a run in a chain of automations, only for a run that has a parent. `max` is the server's
// depth limit (3 when it did not say).
export const CHAIN_MAX_FALLBACK = 3

export default function ChainChip({ row, max = CHAIN_MAX_FALLBACK }) {
  if (!row?.parent_run_id) return null
  return (
    <span className="v3-mon-badge" title={`Automação seguida da cadeia. A de número ${max + 1} é pulada.`}>
      {`Cadeia ${(row.chain_depth ?? 0) + 1} de ${max}`}
    </span>
  )
}
