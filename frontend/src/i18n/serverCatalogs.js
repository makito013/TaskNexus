// The lists the server describes in Portuguese (agent tools, variables of a command, built-in "/" commands), by name, in the
// language of the screen. A name without a text here shows what the server sent: it may be newer than the app.
import { textsOf } from './index.js'

function textFor(group, name, sent) {
  const texts = textsOf('serverCatalogs', group)
  return Object.hasOwn(texts, name) ? texts[name] : sent
}

// { name, label } of `capabilities.tools`.
export const toolLabel = (tool) => textFor('tools', tool.name, tool.label)

// { name, label } of `capabilities.variables`.
export const variableLabel = (variable) => textFor('variables', variable.name, variable.label)

// { name, description, description_is_default } of a "/" command. A description written by the person, by a file on disk or by
// the CLI is content: it is shown as it is.
export const commandDescription = (command) => (
  command.description_is_default ? textFor('commands', command.name, command.description) : command.description
)
