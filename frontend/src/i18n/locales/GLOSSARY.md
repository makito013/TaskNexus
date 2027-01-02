# Glossary

Fixed terms of the interface. Every catalog uses them; a term missing here is added before it is translated.

## Rules

- One whole sentence per key. Never join translated pieces in code.
- Plurals use `_zero`, `_one` and `_other`. `_zero` is required in pt-BR ("0 pendentes"); zh-CN has no `_one`.
- Keys are in English and name the meaning, not the wording.
- A key whose text is ambiguous on its own gets a note in `context.json`.
- What people and agents write (titles, names, messages, terminal output) is never translated.
- Codes of errors sent by the server live in `serverErrors:codes`, texts of its lists in `serverCatalogs`.

## Never translated

TaskNexus, Claude, Codex, Antigravity, MCP, PTY, CLI, push (the technology), the names of the pets and of the models.

## Terms

In the code `workspace` is what the screen calls "Projeto", and `project` is what it calls "Pasta".

| In the code | pt-BR | en |
|---|---|---|
| workspace | Projeto | Project |
| project | Pasta | Folder |
| board | Board | Board |
| card | Card | Card |
| column | Coluna | Column |
| chat | Chat | Chat |
| automation | Automação | Automation |
| run | Run | Run |
| artifact | Artefato | Artifact |
| task | Tarefa | Task |
| due date | Prazo | Due date |
| settings | Configurações (menu: Ajustes) | Settings |
| approval | Aprovação | Approval |
| subagent | Subagente | Subagent |
