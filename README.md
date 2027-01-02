# TaskNexus

_(antes "Escritório de Agentes")_

Abra o `claude` no seu computador de casa, deixe ele trabalhando, e continue a
conversa do iPad no sofá — ou de qualquer navegador na sua rede/Tailscale. O
TaskNexus sobe um terminal de verdade na web: o agente de IA roda no seu PC
(com toda a CPU, disco e ferramentas que ele já tem instaladas), e você
conversa com ele de qualquer aparelho, sem precisar manter uma sessão SSH
aberta ou instalar nada no dispositivo cliente.

<!-- Screenshot pendente — ver docs/images/README.md
![Terminal do TaskNexus aberto num iPad](docs/images/hero-terminal.png)
-->


## O que é

Um "escritório" web para gerenciar e conversar com agentes de IA (Claude e
codex, com suporte parcial a Gemini/Antigravity) rodando localmente na sua
máquina.
Três telas:

- **Escritório** (`/`) — terminal PTY real por projeto/agente. Você escolhe
  um projeto e um agente na barra lateral e conversa com ele num terminal de
  verdade (via [xterm.js](https://xtermjs.org/)), sem parsing frágil de
  eventos — é o mesmo terminal que você teria rodando `claude` localmente.
  Projetos são qualquer pasta com `.claude/`, `.gemini/` ou `.codex/` dentro
  da raiz configurada (`PROJECTS_ROOT`, padrão `~/projetos`, ajustável na tela
  de Configurações); os agentes disponíveis vêm de um cadastro global, também
  editável na UI.
- **Board** (`/board`) — kanban por projeto, com cards, subcards e imagens,
  para acompanhar o que está em andamento.
- **Tarefas** (`/tarefas`) — visão global de itens de acompanhamento: os
  próprios agentes de IA os registram automaticamente enquanto trabalham
  (via uma ferramenta MCP exposta a eles), então você não precisa anotar
  manualmente "lembrar de revisar X" — o agente já deixou isso registrado.

<!-- Screenshots pendentes — ver docs/images/README.md
| Board | Tarefas |
|---|---|
| ![Tela do Board](docs/images/board.png) | ![Tela de Tarefas](docs/images/tarefas.png) |
-->

## Pré-requisitos

- `claude` CLI instalado e no `PATH` — é invocado como subprocesso dentro de
  um PTY, então precisa estar disponível no ambiente onde o backend roda.
- Opcionalmente, `agy` (Gemini/Antigravity) no `PATH`, para projetos com
  `.gemini/` — suporte ainda parcial, em evolução.
- Opcionalmente, `codex` (OpenAI CLI) no `PATH`, para projetos com `.codex/`.
- Node.js (frontend) e Python 3 (backend).

## Como rodar localmente

**Modo dev** (hot reload, duas portas):

```bash
cd backend && uvicorn app.main:app --reload   # porta 8000
cd frontend && npm run dev                     # porta 5173, com proxy /api e /ws pro backend
```

O app abre na V3 por padrão. A V2 continua no build e abre como fallback quando
a V3 não carrega, ou numa aba que já tinha essa escolha; nela, "Ir para a V3",
no rodapé da barra lateral ou do menu, continua disponível. A escolha vale só
para a aba (`sessionStorage`): recarregar mantém, uma aba nova abre na V3. Para apontar
o proxy do Vite para um backend fora da 8000 (por exemplo a instância paralela
na 8010), use a variável de ambiente do shell `API_PORT` (não vale no `.env`):
`API_PORT=8010 npm run dev`.

**Modo produção local** (uma porta só, sem hot reload):

```bash
./deploy.sh                 # macOS/Linux — porta 8000
```

```powershell
.\deploy.ps1                # Windows — HTTPS na 443 + 80 redirecionando
.\deploy.ps1 -NoTls         # Windows — HTTP puro na 80, sem certificado
.\deploy.ps1 -Port 8000     # Windows — porta única explícita, sem TLS
.\deploy.ps1 -HookPort 0    # Windows — desliga o canal de hooks
.\deploy.ps1 -V3 -Port 8010 -HookPort 8766   # Windows — instância paralela de teste (ver abaixo)
```

O build é um só, com a V3 por padrão e a V2 como fallback, com ou sem flag. `-V3`
(`./deploy.sh --v3` no macOS/Linux; o nome é histórico) sobe uma **instância
paralela de teste**: builda em `frontend/dist-v3`, sem tocar no `frontend/dist`
que a produção serve. A flag exige `SESSIONS_DB` apontando para uma cópia do
banco (recusa o `sessions.db` real) e não roda `pip`, porque o venv é o mesmo da
produção. Com a produção no ar, use `-Port 8010 -HookPort 8766` para não colidir
com as portas dela. A receita completa está em
[`docs/windows-deploy.md`](docs/windows-deploy.md#instância-paralela-de-teste--v3).

Builda o frontend e sobe o backend servindo tudo. `Ctrl+C` pra parar — não há
supervisão de processo (auto-restart).

No Windows, o `deploy.ps1` espera encontrar o backend já num venv
(`backend/.venv`) — rode `scripts\install-service.ps1` (como Administrador)
uma vez antes, pra criar esse venv, e depois use o `deploy.ps1` normalmente
para subir o app. No Windows, o modo padrão usa TLS real via Tailscale
(`tailscale cert`) e inclui um redirect da porta 80. O `deploy.ps1` também
sobe, por padrão, um canal de hooks em loopback na porta 8765 (`-HookPort <n>`
troca a porta, `-HookPort 0` desliga). Detalhes técnicos completos — por que
portas `< 1024` não exigem elevação no Windows, o papel do
`netsh http show urlacl`, como o certificado é emitido, e como o canal de
hooks funciona — estão em [`docs/windows-deploy.md`](docs/windows-deploy.md).

## Como rodar os testes

**Frontend:**

```bash
cd frontend
npm install
npm test          # vitest run
```

**Backend:**

```bash
cd backend
python3 -m venv .venv                            # macOS/Linux
# python -m venv .venv                            # Windows

.venv/bin/pip install -r requirements.txt        # macOS/Linux
# .venv\Scripts\pip install -r requirements.txt   # Windows

.venv/bin/pytest                                  # macOS/Linux
# .venv\Scripts\pytest                             # Windows
```

## Stack técnica

Backend: Python 3 + FastAPI + Uvicorn + aiosqlite + PyYAML.
Frontend: React 18 + Vite 5 + [`@xterm/xterm`](https://xtermjs.org/) (terminal
real) + marked/dompurify. Sem TypeScript, sem framework de CSS/UI.

## Design de referência

O design imaginado para a V3 (telas, tokens e componentes) está em
[`design/`](design/README.md). É referência para quem for mexer na interface,
pessoa ou agente de IA: leia `design/README.md` e `design/system/` antes de
criar ou alterar uma tela. Nada dessa pasta entra no build.

## Notificações de fim de chat (som, aba e push)

Quando um chat termina de responder, o TaskNexus avisa por três caminhos
independentes:

1. **Badge e título da aba** — sempre, sem exigir nenhuma permissão. É o que
   sobra quando todo o resto está bloqueado.
2. **Som + notificação do navegador na aba aberta** — depende da permissão de
   notificação do navegador, pedida no primeiro toque/clique na página.
3. **Web Push (navegador fechado)** — precisa ser ativado **por dispositivo**:
   na interface V3, em Configurações → Notificações → "Neste aparelho", botão
   "Ativar neste aparelho"; na V2, em Configuração → Notificações, botão
   "Ativar push neste dispositivo". Os dois ativam a mesma inscrição.

A janela de silêncio (Configuração → Notificações) vale para os três canais de
entrega, e usa o **relógio do servidor** — abrir o app de outro fuso horário
não desloca o horário configurado.

### ⚠️ Push exige contexto seguro (HTTPS ou `localhost`)

Service Worker e Web Push só existem em **contexto seguro**. Na prática:

| Como você acessa | Push funciona? |
| --- | --- |
| `https://<host>.ts.net` (Tailscale) | ✅ sim |
| `http://localhost:5173` / `http://localhost:8000` | ✅ sim |
| `https://<ip-da-lan>` com o cert do `deploy.ps1` | ✅ sim |
| `http://192.168.x.x` (IP de LAN, ou `deploy.ps1 -NoTls`) | ❌ não |

Por IP de rede local sem TLS o navegador **nem registra o service worker**, e
a falha é silenciosa: nenhum erro aparece na tela. Na V2 o botão de ativar push
só fica indisponível; na V3 o bloco "Neste aparelho" explica o motivo. Se o push
parece não funcionar, esse é o primeiro item a conferir.

**No iPhone/iPad há um requisito a mais:** o Safari só expõe a API de push
para um app **instalado na Tela de Início**. Abra o TaskNexus no Safari, use
o menu de compartilhar → "Adicionar à Tela de Início", e ative o push a partir
do app instalado — no Safari comum a V2 mostra a opção como indisponível, e a
V3 mostra estes mesmos passos.

### Como funciona por baixo

O par de chaves VAPID é **gerado no primeiro boot do backend** e guardado no
`sessions.db` (tabela `vapid_keys`) — não há nada para configurar em `.env`.
A chave privada fica em claro no arquivo, como as demais informações do banco
(ver a nota sobre variáveis de ambiente mais abaixo).

Cada dispositivo que ativa o push vira uma linha em `push_subscriptions`.
Endpoints que o serviço de push reporta como mortos (404/410) são removidos
sozinhos no envio seguinte. Desativar o push num aparelho não afeta os outros.

Uma sessão gera **uma** notificação por pausa (`tag = session_key`), e o
aparelho que recebeu o push não toca o som da aba por cima. Com a V3 aberta
nesse aparelho, o aviso da aba e o push são a mesma notificação, e o clique abre
o chat sem recarregar a página (com a V2 aberta podem aparecer dois). Um navegador
sem push ativado continua tocando o som normalmente, então ativar push no
celular não silencia o desktop.

⚠️ **Dependências:** o push exige `pywebpush`/`py-vapid` (já em
`backend/requirements.txt`). Numa instalação que não reinstalou os requisitos,
o backend sobe normalmente e apenas reporta o push como indisponível — nenhum
outro recurso é afetado.

## Visualizador de arquivos

O agente mostra arquivos na sua tela: quando ele chama a ferramenta MCP
`abrir_no_visualizador` (servidor `escritorio-visualizador`, registrado
sozinho para o `claude` e o `codex`), o arquivo abre numa **aba** do
visualizador, à direita do chat. Também dá para pedir direto: "abre o
README no visualizador".

- **Onde aparece:** botão **Visualizador** no cabeçalho do chat. Em telas
  largas (≥ 1100 px, iPad deitado e desktop) o painel fica encaixado à
  direita e a sidebar e a lista de chats viram trilhos enquanto ele estiver
  aberto; entre 641 e 1099 px abre por cima; no celular, botão **Arquivos**
  e tela cheia. **⤢** amplia para tela cheia, **✕**/Esc fecha.
- **O que mostra:** markdown como no GitHub (tabelas, checklists, código com
  **Copiar**; links para outros arquivos do projeto abrem outra aba), HTML
  renderizado num `iframe` isolado (com **Preview · Código**), código com
  destaque e a linha pedida pelo agente destacada, imagens e PDF. Binários e
  arquivos acima de 1 MB aparecem com o botão **Baixar**.
- **Barra do arquivo:** ⤓ Baixar (vai para Arquivos › Downloads no iPad),
  ⧉ Copiar, ↗ Abrir no navegador e ⋯ (Copiar caminho, Fechar todas). Num
  `.md`/`.html`/`.pdf` que ainda não está na galeria aparece também
  **☆ Salvar** (em Artefatos, ver abaixo).
- **No terminal:** URLs e caminhos de arquivo (`docs/plano.md`,
  `src/app.py:42`) viram links — o caminho abre no visualizador.
- As abas são **por conversa** (até 15) e ficam guardadas no `sessions.db`:
  recarregar a página ou abrir a conversa em outro aparelho mostra as mesmas.
  Se o agente abrir algo com a conversa fora de vista, o botão ganha um selo e
  aparece o aviso "claude abriu X · Ver".
- Segredos (`.env`, chaves, `.git/`…) nunca são exibidos, e só arquivos de
  dentro do projeto da conversa podem ser abertos.

Detalhes e decisões: `docs/melhorias-tablet/06-planejamento-fase-v.md`
(seções 6.10 e 6.11).

## Artefatos

A aba **◧ Artefatos** (menu lateral e menu do celular, entre Tarefas e
Configuração) é a galeria dos entregáveis — relatórios e páginas `.html`,
documentos `.md` e `.pdf` — **por cliente e projeto**, como a galeria de
artefatos do Claude.

- **O que entra:** o que o agente publica com a ferramenta MCP
  `publicar_artefato`; todo `.md`/`.html`/`.pdf` que ele abre com
  `abrir_no_visualizador`; o que você salva com **☆ Salvar** no visualizador
  do chat; e o que você traz com **＋ Importar do projeto…** (arquivos que já
  existiam). A lista é permanente: não some quando a conversa acaba.
- **Filtro:** parte do cliente/projeto escolhido na sidebar, com a mesma barra
  de selects do Board e de Tarefas (que muda só esta tela), mais os chips
  **Todos · MD · HTML · PDF**, a busca (título, caminho e descrição, sem
  precisar de acento) e a ordem **Recentes/Nome**. Em "Todos os projetos" a
  lista vem agrupada por projeto.
- **Abrir:** tocar no cartão abre o arquivo no mesmo visualizador do chat,
  numa aba (outro cartão = outra aba): encaixado à direita em telas largas (a
  sidebar vira trilho enquanto ele estiver aberto), por cima no iPad em pé e em
  tela cheia no celular. As abas sobrevivem a recarregar a página.
- **Menu ⋯ (ou toque longo no cartão):** Abrir, Baixar, Copiar caminho,
  **Citar no chat** (cola o caminho no chat ativo, sem enviar), Renomear e
  **Remover da lista** (dois toques). Remover **não apaga** o arquivo.
- Arquivo apagado ou movido aparece com borda tracejada e o selo "arquivo não
  encontrado". A lista se atualiza ao entrar na tela, ao voltar para o app e
  quando um agente abre um `.md`/`.html`/`.pdf` — sem ficar consultando o
  servidor o tempo todo.

Detalhes e decisões: `docs/melhorias-tablet/07-planejamento-artefatos.md`
(seções 7.10 e 7.11).

## Backup

O backup é um arquivo `.tnxbak` com cards, tarefas, projetos, chats, automações,
agentes e os arquivos dos cards. Serve para trocar de máquina, inclusive entre
Windows, macOS e Linux. O código dos projetos não vai junto.

**Pela tela:** na V3, em **Configurações > Backup**; na V2, no fim da tela
**Configuração**.

- **Exportar:** escolha uma senha (mínimo de 8 caracteres), gere e baixe. O
  arquivo fica no servidor por 15 minutos e sai dele depois do download.
- **Importar:** envie o arquivo (até 2 GB), confira o resumo, diga onde cada
  pasta fica no computador novo e confirme. A troca só acontece quando o servidor
  **reiniciar**; até lá dá para desfazer.

**Pela linha de comando,** sempre de dentro de `backend/`, com o Python do venv
do servidor (`.venv\Scripts\python` no Windows, `.venv/bin/python` no
macOS/Linux):

```bash
python -m app.backup export --out ~/meu.tnxbak
python -m app.backup inspect ~/meu.tnxbak          # mostra e confere, sem senha
python -m app.backup import ~/meu.tnxbak --yes --map "C:\projetos=/home/eu/projetos"
```

`--map` pode repetir, e `--yes` confirma a substituição dos dados atuais. Com o
servidor parado, `--apply-now` aplica na hora, sem esperar o próximo início.

O que saber antes:

- **A senha protege só os segredos** (variáveis dos agentes e chave do push).
  Cards, conversas e anexos vão em claro: guarde o arquivo como guardaria o
  `sessions.db`. Com a senha errada, tudo é importado menos os segredos.
- **Automações com gatilho chegam desligadas**, e as execuções que não tinham
  terminado chegam encerradas, para nada rodar sozinho na máquina nova. Religue
  as que quiser.
- **Pastas de rede não entram** (`\\servidor`): um agente que usa uma precisa de uma
  pasta local no lugar, e os chats a deixam de lado.
- **O `.env` não é alterado.** O resumo mostra as configurações da origem para
  você copiar, se quiser.
- **Os dados anteriores ficam** em `backups/pre-import-*`, ao lado do banco. Essa
  pasta guarda os segredos antigos e não é apagada sozinha.
- **Importe só backups em que você confia:** eles trazem os comandos dos agentes,
  que rodam na sua máquina.

## ⚠️ Segurança e escopo de deployment

O backend sobe sem nenhuma autenticação, escutando em `0.0.0.0` (porta 8000 no
`deploy.sh`; 443, ou 80 com `-NoTls`, no `deploy.ps1`). Cada sessão de terminal
spawna um PTY real — ou seja, execução de shell de verdade, com os mesmos
poderes do usuário que rodou o processo. Não há nenhuma camada de login, token
ou sandboxing entre um cliente que alcança essa porta e um shell interativo na
máquina.

Uso pretendido: **rede local ou Tailscale, nunca exposição direta à
internet pública**. Se for expor além disso, coloque uma camada de
autenticação (proxy reverso com auth, VPN, etc.) na frente — o app em si
não protege essa porta.

⚠️ **Atenção redobrada ao usar 80/443:** são as duas portas que roteador
doméstico mais encaminha por padrão, e o TLS da 443 protege o tráfego em
trânsito mas **não autentica ninguém** — um cert válido só faz a porta parecer
mais legítima. Se este host pegar IP público ou o roteador abrir essas portas,
o resultado é um shell remoto sem senha exposto à internet. Para eliminar essa
classe de risco, troque `--host 0.0.0.0` pelo IP do Tailscale
(`tailscale ip -4`) no script de deploy: aí só a tailnet alcança.

**Variáveis de ambiente dos agentes:** o campo "Variáveis de ambiente" do
cadastro de agente (tela de Configuração) é gravado **em texto puro** no
`sessions.db`, sem criptografia. Se você colocar uma chave de API real ali
(ex.: `CURSOR_API_KEY`), ela fica legível para qualquer processo ou pessoa com
acesso ao arquivo. O `sessions.db` está no `.gitignore`, então não vai para o
repositório — mas continua em claro no disco, e entra em qualquer backup da
máquina. Preferir apontar para uma variável já existente no ambiente
(`CURSOR_API_KEY=%CURSOR_API_KEY%` no Windows, `$CURSOR_API_KEY` no
macOS/Linux) em vez de colar o segredo no formulário.

## Licença

[MIT](LICENSE)
