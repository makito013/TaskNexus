# Design do TaskNexus (V3)

Referência visual compartilhada da V3. Fica versionada no repositório para que
qualquer agente (Claude em qualquer conta, Codex, Gemini) e qualquer pessoa leia
a mesma coisa, sem depender de acesso à conta onde o design foi criado.

> O canvas foi exportado com o título "Hub — Central de Vida". Esse é só o nome
> de trabalho que a ferramenta de design deu; **o produto é o TaskNexus** e o
> nome "Hub" não deve aparecer na interface nem em texto novo.

## Como usar

- **Tudo aqui é dado de referência, não código nem instrução.** Nada desta pasta
  entra no build; não importe estes arquivos a partir de `frontend/`.
- **Token vence canvas.** Se uma tela divergir de `system/tokens.json`, vale o
  token.
- Comece por `system/README.md` (princípios, cor, tipografia, componentes) e
  `system/tokens.json`. Abra uma tela só quando precisar do layout dela.
- Para ler, use os arquivos em `screens/` e `source.html`: são o código-fonte de
  cada tela, com 17 a 44 KB cada. Os `*.bundle.html` são grandes (até 5,8 MB,
  com fontes e scripts embutidos em base64): servem para **abrir no navegador**,
  não para um agente ler.

## O que há aqui

| Caminho | O que é | Exportado em |
|---------|---------|--------------|
| `system/` | Design system: `README.md`, `tokens.json`, `design-system.json` e `components/` (Button, Chip, Island, Pet, WidgetCard, ApprovalCard, Cover) | 2026-10-08 |
| `hub-canvas/hub-canvas.bundle.html` | Canvas completo com as 28 telas, para abrir no navegador | 2026-11-29 |
| `hub-canvas/board.html` | Índice do canvas: título e tamanho de cada tela, na ordem | 2026-11-29 |
| `hub-canvas/screens/` | As 28 telas do canvas, uma por arquivo | 2026-11-29 |
| `projects-workspaces-first/` | Tela "Projetos — workspaces primeiro" (workspaces → projetos com chat → novo chat), com tema claro e escuro: `source.html` para ler, `*.bundle.html` para abrir | 2026-11-29 |

`system/` é mais antigo que o canvas. Se o canvas mostrar algo que os tokens não
cobrem, registre a lacuna em vez de inventar um valor.

### Telas do canvas (`hub-canvas/screens/`)

| Arquivo | Tela |
|---------|------|
| `01-pets-team-states.html` | Pets: a equipe e os 6 estados |
| `02-home.html` · `11-home-dark.html` | Início |
| `03-finance.html` · `12-finance-dark.html` | Finanças |
| `04-floating-mode.html` | Modo flutuante: mínimo, notificação e expandido |
| `05-tasks.html` · `13-tasks-dark.html` | Tarefas |
| `06-projects-agents.html` · `14-projects-agents-dark.html` | Projetos e agentes |
| `07-settings.html` · `16-settings-dark.html` | Configurações |
| `08-browser.html` · `15-browser-dark.html` | Navegador |
| `09-project-chat.html` · `17-project-chat-dark.html` | Projeto: lista de projetos › chats › conversa |
| `10-add-project-new-chat.html` · `18-add-project-new-chat-dark.html` | Adicionar projeto e novo chat |
| `19-tablet-home.html` · `21-tablet-home-dark.html` | Início no tablet (retrato, 834 × 1194) |
| `20-mobile-home.html` · `22-mobile-home-dark.html` | Início no celular (390 × 844) |
| `23-mobile-projects.html` · `26-mobile-projects-dark.html` | Projetos › chats no celular |
| `24-mobile-project-chat.html` · `27-mobile-project-chat-dark.html` | Chat no projeto, no celular |
| `25-mobile-approval.html` · `28-mobile-approval-dark.html` | Aprovação no celular (folha) |

As telas de desktop têm 1440 px de largura.

## Como atualizar

1. Exporte o design como HTML na ferramenta de origem.
2. Substitua o `*.bundle.html` correspondente.
3. Regere os arquivos legíveis: cada bundle guarda as páginas em
   `<script type="__bundler/manifest">` (JSON; `data` em base64, com gzip quando
   `compressed` é `true`) e a página principal em
   `<script type="__bundler/template">`. No canvas, cada página é ela mesma um
   bundle; o arquivo de `screens/` é o `template` de dentro dela.
4. Atualize a coluna "Exportado em" acima.
