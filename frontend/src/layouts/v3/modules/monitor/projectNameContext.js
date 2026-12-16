import { createContext, useContext } from 'react'

// The name of a project by its key, for the reasons of a run in the monitor (lot 3.5, CA1.8: "O card não tem pasta" and
// the codex trust name the card's project, never its path). The screen that hosts the monitor already reads the project
// registry and hands its resolver down; without one the reasons show the key.
const ProjectNameContext = createContext(null)

export const ProjectNameProvider = ProjectNameContext.Provider

// -> (key) => name | null, or null when the host gave none.
export function useProjectName() {
  return useContext(ProjectNameContext)
}
