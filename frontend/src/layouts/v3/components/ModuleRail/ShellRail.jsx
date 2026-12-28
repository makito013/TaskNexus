import { useAssistantPrefs } from '../Assistant/AssistantPrefsContext.jsx'
import ModuleRail from './ModuleRail.jsx'
import { useRailStatus } from './useRailStatus.js'

// The module rail of the shell: ModuleRail only draws, this one brings it what each item shows and the chosen look.
export default function ShellRail(props) {
  const statusById = useRailStatus(props.activeId)
  const { railStyle } = useAssistantPrefs()
  return <ModuleRail {...props} statusById={statusById} railStyle={railStyle} />
}
