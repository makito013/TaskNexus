import Chip from '../../components/Chip/Chip.jsx'
import RunStateChip from '../automations/RunStateChip.jsx'
import { rowState } from './activityModel.js'

// The state of a row of the activity, always as text: a run uses the chip of the runs (with its glyphs); a chat or a
// terminal uses the same chip with its own label.
export default function ActivityStateChip({ row }) {
  if (row.kind === 'run') return <RunStateChip status={row.status} />
  const { label, accent } = rowState(row)
  return <Chip tone="state" accent={accent ?? 'soon'} data-status={row.status}>{label}</Chip>
}
