# Card 349: Chat do Claude usa o Chrome com aprovação e escolha de navegador

Todo chat do Claude com pessoa passa a iniciar com o Claude in Chrome, em qualquer instalação, agente ou perfil, com aprovação própria do TaskNexus para as ações no navegador. A CLI decide se o Chrome existe ali e uma chave o desliga por instalação ou por agente. Com dois ou mais navegadores listados, nada acontece antes de um cartão de seleção aprovado. Automações continuam sem navegador. Card 349.

Status: **refinado**, pronto para desenvolvimento, em 2026-12-25. Nada implementado. O merge depende da validação com dois navegadores (K5).

Legenda: **[V]** verificado (no código ou em execução); **[I]** inferência; **[NV]** não verificado; **[D]** documentação oficial da ferramenta.

## O quê

- Chat do Claude com pessoa inicia com o Claude in Chrome, sem depender de nome, id ou perfil do agente. Se o Chrome não estiver disponível ali, o chat abre normalmente e informa quando o navegador for pedido.
- A chave `CHAT_CHROME_ENABLED` desliga o recurso na instalação ou em um agente; desligar em qualquer um dos dois vence.
- Com dois ou mais navegadores listados, cartão de seleção obrigatório antes de qualquer ação, mesmo em "permitir tudo". O agente é orientado a perguntar antes qual usar, mas essa pergunta não é garantida.
- Fora de "permitir tudo", as ações no navegador pedem aprovação, e o cartão também oferece "Permitir o navegador nesta conversa".
- Digitar `/chrome` no chat traz o estado real da conexão e os navegadores, ou o motivo de não estar disponível.
- Automações executadas pelo chat têm toda chamada ao Chrome negada.

## Por quê

Pelo chat, o Claude não acessa o Chrome como no terminal: a sessão do chat não carrega o Claude in Chrome, e a provável saída é recorrer a outro navegador automatizado (não reproduzido). O pedido é usar o navegador já logado e escolher qual quando houver mais de um. Como esse navegador tem as sessões logadas do dono e há ações irreversíveis, a aprovação não pode depender só do comportamento interno da ferramenta de linha de comando.

## O que foi verificado

- **[V]** Sem a flag, a sessão do chat não carrega o servidor `claude-in-chrome`; com `--chrome` ele carrega e conecta, com 20 ferramentas, nos três perfis com login claude.ai testados.
- **[V]** Cada perfil lista só os navegadores da própria conta claude.ai. Com um processo de outro perfil vivo, o primeiro continuou listando o seu.
- **[V]** `--chrome` em outro perfil reescreve o registro de ligação do Chrome (manifesto); o último a iniciar vence e um início posterior o devolve. Nenhum efeito prático foi observado. **[NV]** pasta de perfil apagada ou versões diferentes da CLI.
- **[V]** A listagem de navegadores executou sem pedir aprovação, por isso o TaskNexus precisa de um controle próprio. Esse controle funcionou nos modos `default`, `acceptEdits` e `plan`, e em subagente, testado com a listagem.
- **[V]** `select_browser` chama `can_use_tool` (modo `default`).
- **[V]** O sucesso da seleção é `Selected browser "<nome>".` e a listagem seguinte traz `inUse: true`. A resposta é uma lista de blocos de texto com JSON puro; `onThisComputer` não veio.
- **[V]** Só **um** navegador foi listado por conta, embora o dono relate ter aberto dois em cada. **[I]** Duas janelas, ou perfis do Chrome sem a extensão conectada, não contam como dois navegadores.
- **[NV]** Comportamento com dois ou mais navegadores e aprovação de ações em página.

## Respostas do dono (2026-12-25)

- **P1, aprovação fora de "permitir tudo": B.** O cartão também oferece "Permitir o navegador nesta conversa". Depois disso, ler, navegar, clicar, digitar e lotes só com essas ações passam sem cartão, inclusive um clique que envia, compra ou exclui. Executar JavaScript, enviar arquivo e gravar GIF continuam pedindo cartão. A liberação cai se o navegador mudar, se a conversa for limpa ou após 30 minutos parado, e não vale no modo de planejamento.
- **D1, endereços locais: A (depois da auditoria de segurança).** Abrir endereços locais e os do próprio TaskNexus volta a pedir cartão mesmo com a liberação, e o botão e a documentação avisam do risco. Ainda é possível chegar lá por um link, um redirecionamento ou uma aba já aberta. Custo aceito: testar um app em `localhost` pede cartão a cada endereço aberto.
- **P2, quais agentes: regra genérica.** O dono escreveu: "Tem que ser algo genérico para quando alguém instalar; a pessoa não vai ter os mesmos agentes. Como fazer de forma genérica?"
- **A1, dois toques: aceito.** O cartão sempre aparece.
- **A2, testes com dois navegadores:** o dono relata dois navegadores abertos em cada conta e autoriza os testes. A sonda viu só um por conta, então a validação com dois segue obrigatória antes do merge.

### Como fazer isso de forma genérica?

O TaskNexus não mantém lista de agentes nem olha nomes, perfis ou pastas. São quatro passos:

1. Todo chat do Claude com pessoa pede o Chrome à CLI (a flag `--chrome`), seja qual for o agente de quem instalou.
2. A própria CLI decide se o Chrome existe ali. Isso depende de como aquele agente entra: com login claude.ai, conecta; com chave de API, token ou outro provedor, a documentação diz que não é suportado.
3. O TaskNexus informa o estado real quando você pede o navegador ou digita `/chrome`. O chat abre de qualquer jeito.
4. Quem não quiser desliga com `CHAT_CHROME_ENABLED=0`, na instalação inteira ou só em um agente (no campo "Variáveis de ambiente" do cadastro).

## Onde

- `backend/app/chat/browser.py` (criar): Regra pura do navegador: elegibilidade genérica, ferramentas liberáveis, estado da escolha, veredito, leitura da listagem, leitura do status para `/chrome` e textos.
- `backend/app/chat/permissions.py` (alterar): Negar o Chrome em automações antes de qualquer atalho de aprovação; novo motivo de aprovação.
- `backend/app/chat/engine.py` (alterar): `ChatSpec.chrome` e `chrome_off_reason`, chamadas de retorno do navegador e marcação de início cancelado.
- `backend/app/chat/sdk_engine.py` (alterar): Passar `--chrome` ou, quando preciso, `--no-chrome`, e registrar os controles antes e depois de cada chamada ao navegador.
- `backend/app/chat/runtime.py` (alterar): Estado da escolha, cartões, liberação, limpeza no `/clear`, expansão do `/chrome` e consulta do status com prazo.
- `backend/app/chat/service.py` (alterar): Ligar o Chrome pela regra genérica, compor o prompt condicional e tentar de novo sem o Chrome se o início falhar.
- `backend/app/chat/config.py` (alterar): Ler a chave geral `CHAT_CHROME_ENABLED` em `ChatConfig.from_env`.
- `backend/app/chat/store.py` (alterar): Cadastrar o comando `/chrome` no catálogo.
- `frontend/src/utils/chatEvents.js` (alterar): Guardar no estado o nome do navegador escolhido e os dos outros.
- `frontend/src/layouts/v3/modules/chat/chatLabels.js` (alterar): Textos do cartão de navegador.
- `frontend/src/layouts/v3/modules/chat/PermissionCard.jsx` (alterar): Cartão de seleção e de ação no navegador.
- `frontend/src/layouts/v3/modules/chat/ApprovalSheet.jsx` (alterar): Mesmo conteúdo na folha de aprovação.
- `frontend/src/layouts/v3/components/ApprovalCard/ApprovalCard.jsx` (alterar): Exibir os dados do navegador no cartão.
- `frontend/src/layouts/v3/components/ApprovalCard/ApprovalActions.jsx` (alterar): Rótulo e dica próprios do botão de liberação do navegador.
- `backend/tests/test_chat_sdk_contract.py` (alterar): Contrato com a ferramenta real: disparo do controle e formato da listagem.
- `backend/tests/test_chat_permissions.py` (alterar): Os conjuntos de motivos de negação mudam.
- `backend/tests/test_chat_sdk_translate.py` (alterar): Muda a lista de controles registrados antes das ferramentas.
- `backend/tests/test_chat_sdk_unattended_hooks.py` (alterar): Um teste compara a lista exata de controles; atualizar lista e nome.
- `backend/tests/test_chat_endpoints.py` (alterar): Um teste compara `system_prompt_append` por igualdade e quebra com o texto novo.
- `backend/.env.example` (alterar): Documentar a chave `CHAT_CHROME_ENABLED`.
- `docs/windows-deploy.md` (alterar): Requisitos, primeira instalação, WSL, chave e versão mínima correta da CLI.
- `README.md` (alterar): Chave, requisitos e avisos de segurança do Chrome no chat.

## Regras do controle de navegador

### Regra final do gate (`browser_verdict`, de cima para baixo)

Vale no `PreToolUse` e é reavaliada em `_can_use_tool`, sempre **antes** de `full_access_allows`. Como `select_browser` chama `can_use_tool` **[V]**, "pass" na reavaliação significa permitir sem cartão; sem isso, a regra 5d pediria cartão com um só navegador. Em automação nem chega aqui: `unattended_verdict` nega o prefixo antes.

| # | Condição | Veredito |
|---|---|---|
| 1 | `spec.chrome` falso | deny |
| 2 | `list_connected_browsers` | pass |
| 3 | `switch_browser` | deny (o motivo manda listar e usar `select_browser`) |
| 4 | `browser_batch` com `select_browser`, `switch_browser`, lote aninhado ou `actions` malformado ou vazio | deny |
| 5a | `select_browser`, nenhuma listagem neste processo | deny ("liste antes") |
| 5b | `select_browser`, listagem lida e sem o `deviceId` (inclui lista vazia) | deny |
| 5c | `select_browser`, listagem ilegível | ask (cartão sem nome, com aviso) |
| 5d | `select_browser`, um só listado **e** nenhuma escolha por cartão neste processo | pass |
| 5e | `select_browser`, demais casos | ask, em todos os modos |
| 6 | Sem navegador definido, ou escolha "a reconferir" | deny, com os passos no motivo (em subagente, o motivo manda devolver a escolha ao agente principal) |
| 7 | "Permitir tudo" | pass |
| 8 | Liberação vigente, modo diferente de `plan`, chamada liberável | pass |
| 9 | Resto, inclusive ferramenta desconhecida | ask |

**Liberável (lista fechada):** `read_page`, `find`, `form_input`, `computer`, `navigate`, `get_page_text`, `tabs_context_mcp`, `tabs_create_mcp`, `tabs_close_mcp`, `read_console_messages`, `read_network_requests`, `resize_window`.
- A liberação inclui, portanto, ler o console e as requisições de rede da página. `/chrome` mostra o estado da conexão.
- `navigate` só é liberável com endereço público `http(s)` ou sem esquema, `back` ou `forward`. Endereços locais e do próprio TaskNexus pedem cartão (D1): nome sem ponto, qualquer IP em qualquer forma, `.localhost`, `.local`, `.lan`, `.internal`, `.home.arpa`, `*.ts.net`, nome da máquina e hosts configurados em `CHAT_ALLOWED_HOSTS`, `CHAT_ALLOWED_ORIGINS` e `HOOK_CALLBACK_BASE_URL`. O nome não é resolvido. `javascript:`, `file:` e qualquer outro esquema pedem cartão; normalizar espaços, caracteres de controle e maiúsculas antes de testar, e na dúvida pedir cartão.
- `browser_batch` só é liberável se **todas** as ações o forem pela mesma regra; ação de nome desconhecido pede cartão.
- Sempre cartão fora de "permitir tudo": `javascript_tool`, `file_upload`, `upload_image`, `gif_creator`.

### Regra de confirmar, manter e derrubar a escolha

**Estado (`BrowserState`, em memória, dono: `ChatRuntime`):** `has_listed`, `listed` (`None` = ilegível), `pending_id`, `selected_id`, `selected_by` (`"card" | "auto"`), `card_chosen` (houve escolha por cartão neste processo), `stale` (a reconferir), `granted`, `generation` (sobe a cada mudança de `pending_id` ou `selected_id`).

**Leitor da listagem:** percorre **todos** os blocos de texto e extrai a lista com `deviceId` mesmo com frases em volta. `inUse`, `isLocal` e `onThisComputer` são opcionais.

**Começar uma seleção (antes de executar).** Quando `select_browser` recebe pass no gate, ou allow no cartão: `pending_id` = id; `selected_id` = nada; `granted` = falso. Pelo cartão, também `card_chosen` = verdadeiro.

**Confirmar** (só o id de `pending_id`):
1. `PostToolUse` de `select_browser`. Testar a falha primeiro: `No connected browser has deviceId` limpa `pending_id` e nunca confirma.
2. Sucesso: `Selected browser "` ou `is already the one in use, so nothing changed`.
3. Ou nova listagem com `inUse: true` nesse id.
4. Sem sinal reconhecido, continua pendente (fechado).

`PostToolUseFailure` de `select_browser` limpa `pending_id`.

**Manter:** o escolhido segue valendo enquanto estiver listado e nenhum **outro** vier `inUse: true`. `inUse` ausente não derruba.

**Derrubar** (escolha, ou pendência, e liberação): outro id vem `inUse: true`; o id some da listagem; `/clear` (`session.id_changed`, que também zera `card_chosen`); fim do processo. Evidência contrária sempre vence.

**Listagem ilegível:** derruba a liberação sempre; derruba a escolha se ela era automática ou estava "a reconferir"; mantém a escolha por cartão já confirmada; não altera `pending_id`. Assim o caso K2 não entra em laço.

**Definir sozinho (sem cartão):** só com `card_chosen` falso e exatamente um listado.
- Se o escolhido por cartão sumir, o que sobrar exige cartão.
- Se a escolha era automática e aparecerem dois ou mais, ela cai e exige cartão.
- Com vários, `inUse` sozinho **nunca** define.

**A reconferir:** qualquer `PostToolUseFailure` de ferramenta do Chrome liga `stale`. A regra 6 nega até nova listagem. Se a escolha sobreviver à listagem, `stale` desliga e a liberação continua. `stale` também desliga quando a escolha é derrubada e quando uma nova seleção é **confirmada**; sem isso, a listagem ilegível prenderia o gate em laço. Não se sabe se uma negação também dispara esse hook **[NV]**; no pior caso custa uma listagem.

**Cartão aberto quando o navegador muda:** `_Pending` guarda a `generation`. Em `_can_use_tool`, logo após `await future`, um allow de **ação** vira deny se a `generation` mudou ou o gate agora nega; um allow de **seleção** vira deny se a regra 5 agora nega. A liberação só liga (em `on_won`) se a `generation` ainda for a mesma.

### O que o dono pode esperar

Quando a listagem mostrar dois ou mais navegadores, nenhuma ação acontece antes de você aprovar um cartão com o nome do navegador e os nomes dos outros. O agente é orientado a perguntar antes qual você quer, mas essa pergunta não é garantida: a própria CLI diz ao modelo "No question is needed" quando há última escolha salva **[V]**. O gate também não sabe de um navegador conectado depois da última listagem.

### Contratos e detalhes de implementação

- `ChatSpec.chrome: bool = False` e `ChatSpec.chrome_off_reason: "disabled" | "start_failed" | None`. `chrome` verdadeiro passa `--chrome` num único `extra_args` junto com `strict-mcp-config`. `chrome` falso não passa flag, exceto quando `CLAUDE_CODE_ENABLE_CFC` está no ambiente efetivo (backend ou agente): a variável carrega o Chrome sozinha, então passa `no-chrome` **[V]**.
- `EngineCallbacks`:
  - `browser_gate(tool_name, tool_input, agent_id) -> (verdict, reason)`, padrão `deny`; matcher `mcp__claude-in-chrome__.*`, `on_failure="block"`;
  - `browser_result(tool_name, tool_input, tool_response) -> str | None` (`PostToolUse` de listagem e seleção; o retorno vira `additionalContext`);
  - `browser_failure(tool_name)` (`PostToolUseFailure` do prefixo).
- Hooks do navegador: registrados só em chat não automático, mesmo com `chrome` falso.
- Elegibilidade genérica: `browser.chrome_requested(agent, unattended, enabled)` é verdadeiro quando `agent.ia == "claude"`, `unattended is None` e a chave não desliga, nem a geral (`enabled`, lida só em `ChatConfig.from_env`) nem a das variáveis do agente. Não entram na decisão: id ou nome do agente, `CLAUDE_CONFIG_DIR`, `ANTHROPIC_*`, sistema operacional e caminho do manifesto.
- Valores de `CHAT_CHROME_ENABLED`, sem diferenciar maiúsculas nem espaços:

| Valor | Efeito |
|---|---|
| ausente, vazio, `1`, `true`, `on`, `yes` | ligado |
| `0`, `false`, `off`, `no` | desligado |
| qualquer outro | desligado, com registro no log |

A mudança da chave vale no próximo início do processo do chat.

- Evento `permission.request` (campos aditivos): `reason: "browser_action"`, `allow_session`, `browser_name`, `other_browser_names`.
- `decide` com `scope="session"` em ferramenta do navegador: tratado antes de `build_decision`; allow **sem** `updated_permissions`; se não liberável, em `plan` ou cartão de seleção, `scope_not_allowed`.
- Repetição sem a flag: só quando `spec.chrome` e o erro for `SpawnFailed` com `reason == "process_error"` ou `ResumeFailed`, **exceto** quando o detalhe trouxer `_RESUME_REFUSED_MARK` (a falha é da retomada, não do Chrome). `chrome_off_reason = "start_failed"` só vale se a tentativa sem a flag funcionar; se ela também falhar, sobe o erro real. Lista positiva: `connector_exposed`, `cli_not_found` e os demais sobem como hoje. Registra o motivo no log e troca o prompt pelo texto fixo de indisponível. Laço com **no máximo uma degradação de cada tipo, em qualquer ordem** (`strict_mcp=True` e `chrome=False`), sempre a partir do spec corrente e mantendo as condições atuais do `strict_mcp`: o Chrome pode falhar primeiro e a tentativa sem ele dar `connector_exposed`. Se não houver mais degradação, sobe o erro real.
  - `runtime.py:589` também usa `process_error` para "start cancelled", que não pode gerar nova tentativa: marcar com uma subclasse (`StartCancelled`, mesmo `reason`), sem comparar o texto. Pelo código, só chega ao `service` se a tarefa dona for cancelada por fora. Um encerramento pedido durante a abertura não cancela essa tarefa (`manager.py`): a repetição pode ocorrer e o processo é fechado em seguida.
- Prompt (inglês, **uma linha ASCII**, composto no `service`, só em chat com pessoa; `with_keep_running_instruction` não muda, porque o terminal também usa; automação continua com `None`). Ele é montado antes de conectar, então é condicional: procurar as ferramentas `mcp__claude-in-chrome__*` (carregadas sob demanda) antes de concluir; sem elas, dizer que o Chrome não está disponível agora, que pode ainda estar conectando, sugerir `/chrome` e não trocar calado para o Playwright. Com elas: preferir `claude-in-chrome` ao Playwright para o navegador do usuário; listar antes; com dois ou mais, perguntar com AskUserQuestion, sem oferecer opção que chame `switch_browser` (com mais de quatro, citar todos no texto); com um, dizer qual é; com zero, explicar como conectar; aba nova; não afirmar "neste computador" só por `isLocal` (usar `onThisComputer` quando vier). O texto fixo de indisponível vale só com a chave desligada ou na repetição sem a flag.
- `additionalContext` da listagem com dois ou mais, calculado **depois** de atualizar o estado: sem escolha válida, "ask the user before selecting; do not offer switch_browser"; com escolha válida, informa qual navegador continua em uso e não pede nova pergunta (outro `select_browser` derrubaria a liberação).

### Estado mostrado no `/chrome`

A consulta ao status só acontece no `/chrome`, depois de registrar a mensagem e antes de enviar ao modelo, nos dois pontos de envio. Ela repete por até 5 s enquanto o servidor estiver ausente ou `pending`, com um único `asyncio.wait_for` como teto em volta da consulta **inteira** (uma leitura sozinha pode levar 60 s e o comando tem 30 s). Vale a última leitura concluída: ausente no fim do prazo é indisponível; `pending` é conectando; `failed` ou `disabled` é indisponível de imediato; nenhuma leitura concluída ou exceção é "ainda não confirmado". O envio sempre segue. O status é informação, não autorização, e `connected` não prova que há navegador.

| Estado | O que dizer |
|---|---|
| desligado | Desligado por `CHAT_CHROME_ENABLED`, na instalação ou neste agente |
| falha no início | O chat abriu sem o Chrome; criar um chat novo ou, no mesmo chat, "Abrir no terminal" e depois "Abrir no chat". Nunca sugerir "Encerrar". Se repetir, desligar com `CHAT_CHROME_ENABLED=0` neste agente |
| conectando / não confirmado | Tentar de novo em instantes |
| indisponível | A CLI não ofereceu o Chrome. Causas **prováveis**: agente sem `/login` claude.ai, chave de API, token ou outro provedor, política da organização, WSL **[D]** |
| conectado, zero navegadores | Instalar ou ativar a extensão na **mesma conta e organização** do agente, reiniciar o navegador na primeira vez e conferir se rede ou proxy bloqueia `bridge.claudeusercontent.com` **[D]** |

O texto nunca mostra valor de variável, e-mail ou caminho.

### Registro de ligação do Chrome (manifesto)

O TaskNexus não lê, grava, restaura nem cita o caminho do manifesto: a CLI é a dona. Não serializar inícios nem criar trava entre perfis. Testes nunca usam `--chrome` com `CLAUDE_CONFIG_DIR` temporário, porque o registro poderia apontar para uma pasta apagada depois.

## Tarefas

### Fase 0: sonda

- **T0** (P): Sonda. Parte já feita, com um navegador por conta: conexão, listagem, seleção, texto de sucesso `Selected browser "<nome>".`, `inUse: true` na listagem seguinte, `select_browser` chamando `can_use_tool`, registro de ligação reescrito pelo perfil que inicia por último e cada conta vendo só os próprios navegadores. Falta repetir com dois navegadores, por script descartável fora do repositório, sem registrar identificadores. Se não houver dois antes, fica para a T9. Não bloqueia o início.

### Fase 1: navegador seguro no chat

- **T1** (P): Teste de contrato: o controle antes da ferramenta dispara e o de depois entrega a listagem no formato observado. Nenhum teste automatizado chama `select_browser` nem usa `--chrome` com `CLAUDE_CONFIG_DIR` temporário.
- **T2** (G): Regra pura: lista fechada de ações liberáveis, endereços e lotes, estado da escolha (confirmar, manter, derrubar, reconferir), veredito, leitor tolerante da listagem, `chrome_requested(agent, unattended, enabled)`, valores da chave, leitura do status para `/chrome` e textos por estado. As regras completas estão na seção "Regras do controle de navegador" de `docs/refinements/349-claude-chat-chrome.md`.
- **T3** (P): Negar as ferramentas do Chrome em automações antes do atalho de aprovar tudo, com código próprio de negação, e criar o motivo `browser_action`. Depende de T2.
- **T4** (M): `ChatSpec.chrome` e `chrome_off_reason`, chamadas de retorno do navegador, argumento único da linha de comando (inclusive `no-chrome` com `CLAUDE_CODE_ENABLE_CFC`) e controles antes, depois e na falha das ferramentas do Chrome. Depende de T1, T2.
- **T5** (G): Estado da escolha no runtime; veredito do navegador antes do "permitir tudo" (em `_can_use_tool`, "pass" permite sem cartão); liberação por conversa; recusa de cartão antigo após troca; limpeza no `/clear`; campos novos no evento de permissão. Depende de T2.
- **T6** (M): Ligar o Chrome pela regra genérica, ler a chave geral e a do agente, compor o prompt condicional no `service` e repetir o início sem o Chrome nas falhas previstas, sem repetir em conector exposto, retomada recusada ou início cancelado. Ajustar o teste que compara o prompt. Depende de T4, T5.
- **T6b** (P): Documentar a chave (a mudança vale no próximo início do processo do chat), os requisitos, a primeira instalação, o WSL e os avisos (endpoint próprio, falta de autenticação, "permitir tudo", mesma versão da CLI no chat e no terminal). Em `docs/windows-deploy.md`, informar que a versão mínima exigida é `2.1.333` e manter `2.1.317` como a versão em que o desligamento dos conectores foi provado. Depende de T6.

### Fase 2: tela e /chrome

- **T7** (P): Comando `/chrome`, sozinho ou com texto depois, enviado direto ou pela fila. Consulta o status com um `asyncio.wait_for` em volta da consulta inteira (até 5 s); Vale a última leitura concluída: ausente no fim do prazo é indisponível; `pending` é conectando; `failed` ou `disabled` é indisponível de imediato; nenhuma leitura concluída ou exceção é "ainda não confirmado". O envio sempre segue. O registro guarda o que foi digitado; automações não expandem. Depende de T2, T4.
- **T8** (M): Cartão de seleção com o nome escolhido e os outros (ou aviso de nome não confirmado). Só para o navegador: botão "Permitir o navegador nesta conversa" e dica "Vale para este navegador, até a conversa ficar parada ou você trocar de navegador". Depende de T5.
- **T9** (M): Validação manual com o dono e navegadores reais (ver estratégia de testes): dois navegadores, segundo perfil, agente sem login, agente só com `ANTHROPIC_BASE_URL`, três chats ao mesmo tempo e medição de contexto, processos, memória e tempo de abertura, com e sem a flag. Avisar antes: selecionar muda a última escolha do perfil (inferência). Depende de T6, T6b, T7, T8.

## Critérios de aceitação

- [ ] **CA01**: Em um chat novo de qualquer agente Claude com login claude.ai, em perfil padrão ou não, o status dos servidores mostra `claude-in-chrome` conectado.
- [ ] **CA02**: Ao pedir "abra tal página no meu Chrome", a aba abre no navegador logado e nenhuma ferramenta do Playwright é chamada. Verificação manual, sem bloqueio por código.
- [ ] **CA03**: Com dois navegadores e uma escolha salva, reprova se alguma ação ocorrer sem cartão de seleção aprovado, ou em navegador diferente do aprovado. A pergunta com a lista é o comportamento esperado, conferido em 3 conversas novas e registrado como "x de 3", sem reprovar por si só.
- [ ] **CA04**: Com um só navegador, não há pergunta e a resposta cita o nome dele.
- [ ] **CA05**: Com zero navegadores, a resposta informa isso e orienta a conexão, sem abrir navegador pelo Playwright. Verificação manual, sem bloqueio por código.
- [ ] **CA06**: "Troque de navegador" leva a novo cartão de seleção antes de qualquer ação no novo. A apresentação das opções em pergunta é esperada, não garantida.
- [ ] **CA07**: Digitar `/chrome` e apertar Enter, com o processo do chat vivo e sem ele, resulta em resposta conforme o estado real (conectado, ainda não confirmado, indisponível ou desligado), sem erro.
- [ ] **CA08**: Nos modos `default`, `acceptEdits` e `plan`, ler página, console ou rede, navegar, clicar, digitar, executar JavaScript ou enviar arquivo não acontece antes da aprovação no cartão ou de liberação vigente (em `plan` pode ser simplesmente negado).
- [ ] **CA08b**: Após a liberação, ler, navegar, clicar, digitar e lotes só com essas ações não geram cartão; JavaScript, envio de arquivo, GIF, abrir endereço local ou do TaskNexus e lote com outra ação geram; em outra conversa o cartão volta.
- [ ] **CA09**: Recusar o cartão deixa a página inalterada.
- [ ] **CA10**: Em "permitir tudo", as ações executam sem cartão; com dois ou mais navegadores, o cartão de seleção continua aparecendo.
- [ ] **CA11**: Um chat de agente sem login claude.ai, ou com `ANTHROPIC_BASE_URL`, abre e responde, e a resposta sobre o navegador corresponde ao status real. Indisponibilidade só é exigida com o servidor ausente.
- [ ] **CA12**: Uma automação em `approve_all` e outra em `tool_list` não têm ferramentas `mcp__claude-in-chrome__*`, ou têm toda chamada negada.
- [ ] **CA13**: Os testes atuais do backend passam e o chat continua com os servidores MCP que já usa, sem conectores claude.ai expostos.
- [ ] **CA14**: Teste em tabela: um agente Claude com id, nome e `CLAUDE_CONFIG_DIR` arbitrários recebe a flag em chat com pessoa.
- [ ] **CA15**: Com a chave desligada no backend, nenhum chat recebe a flag; desligada em um agente, só ele fica sem. A chamada a ferramenta do Chrome é negada nos dois casos.
- [ ] **CA16**: Servidor ausente ou `pending` na primeira leitura de `/chrome` não vira indisponível antes do prazo, e a abertura do chat não espera o Chrome.
- [ ] **CA17**: Manual: com chats de dois perfis abertos, iniciados nas duas ordens, cada um lista os navegadores da própria conta e executa uma ação aprovada no navegador certo, conferida pela página aberta e não só pelo nome.

## Fora de escopo

- Reproduzir o menu `/chrome` do terminal (configuração, reconexão, ligado por padrão).
- Seletor fixo de navegador na interface, se a escolha na conversa atender.
- Instalar ou parear a extensão pelo TaskNexus.
- Agentes Codex e o terminal do TaskNexus, que já funciona.
- Chrome em automações. O executor de automações por terminal não foi verificado.
- Remover ou reconfigurar o Playwright.
- Controlar o navegador do tablet que acessa o TaskNexus: o alcance é o dos navegadores com a extensão conectada à conta.
- Botão ou tela para ligar e desligar o Chrome.
- Ler, gravar ou restaurar o registro de ligação do Chrome (manifesto), serializar inícios ou criar trava entre perfis.
- Suporte a WSL.

## Contingências pré-autorizadas

- **K1**. Quando: Reserva (a sonda confirmou o texto de sucesso e o `inUse`): na validação 1, nenhum dos dois confirmar o navegador aprovado. Então: Confirmar quando todas valerem: cartão aprovado; retorno sem erro nem texto de falha; navegador na listagem seguinte; nenhum outro marcado como em uso. Parar e perguntar se: Outro vier marcado como em uso, ou a ação de teste ocorrer no navegador errado.
- **K2**. Quando: A listagem de navegadores vier ilegível. Então: Já incorporada ao plano (T2, T5): cartão sem nome, com aviso; confirmação só pelo texto de sucesso. Parar e perguntar se: A listagem real com 2 navegadores for ilegível: corrigir o leitor antes do merge.
- **K3**. Quando: Reserva (a sonda observou `Selected browser "<nome>".`): o texto de sucesso da seleção vier diferente. Então: Atualizar a constante e o teste com o texto observado, sem identificadores. Parar e perguntar se: O mesmo texto servir para sucesso e falha.
- **K4**. Quando: O navegador cair: uma ferramenta do Chrome falhar, ou vier como texto comum ("Browser extension is not connected", "No browsers are connected") sem disparar `PostToolUseFailure`. Então: Marcar a escolha para reconferir e exigir nova listagem (falha já prevista em T2 e T4). No caso do texto comum, ampliar o `PostToolUse` para todo o prefixo e tratar esses textos como falha. Parar e perguntar se: A validação 5 mostrar ação indo para outro navegador.
- **K5**. Quando: Não houver dois navegadores listados na mesma conta para validar. Então: Concluir código e testes e deixar o PR aberto. Parar e perguntar se: Não fazer merge nem declarar RF03 (escolha entre navegadores) atendido.
- **K6**. Quando: `claude-in-chrome` aparecer no status dos servidores de um chat sem a flag. Então: Já incorporada ao plano (T4, T6): com o Chrome desligado e `CLAUDE_CODE_ENABLE_CFC` no ambiente efetivo (backend ou agente), passar `no-chrome`, também na repetição. O controle continua negando. Parar e perguntar se: Aparecer sem a variável: a ferramenta mudou o padrão.
- **K7**. Quando: Na validação 2, uma ação executar sem cartão fora de "permitir tudo" e sem liberação. Então: Desligar com `CHAT_CHROME_ENABLED=0`. Parar e perguntar se: Sempre; sem contorno.
- **K8**. Quando: A mensagem for `/chrome` seguido de texto. Então: Já incorporada ao plano (T7): enviar a instrução mais o pedido; `/chrome-browser` e outros nomes não mudam.
- **K9**. Quando: O card 423 entrar antes e alterar os mesmos arquivos do chat. Então: Fazer rebase e rodar de novo os testes do chat. Parar e perguntar se: Conflito em `_can_use_tool`, `decide` ou `_build_options` que mude comportamento.
- **K10**. Quando: A extensão pedir permissão por site no computador. Então: Manter e orientar o agente a pedir a aprovação no computador. Parar e perguntar se: A chamada ficar presa sem erro nem retorno.
- **K11**. Quando: O envio de arquivo (`file_upload`) for recusado mesmo em "permitir tudo". Então: Registrar como limitação, sem contornar.
- **K12**. Quando: Um perfil deixar de listar ou agir depois que outro inicia, ou chats simultâneos derem erro de pipe (`EADDRINUSE`) ou perderem a conexão. Então: Abrir um chat novo do perfil afetado e, se preciso, reiniciar o navegador; no erro de pipe, fechar antes os outros processos que usam o Chrome. Parar e perguntar se: Se repetir, ou se três chats ao mesmo tempo não funcionarem juntos. Não restaurar o registro por código, nem criar fila ou trava.
- **K13**. Quando: Pasta de perfil apagada, ou agentes com versões diferentes da CLI, quebrarem a ligação. Então: Aplicar a mesma ação de K12 e documentar. Parar e perguntar se: Exigir editar registro ou manifesto.
- **K14**. Quando: O início com Chrome falhar em toda abertura de um agente (até 65 s a mais cada). Então: Usar `CHAT_CHROME_ENABLED=0` nesse agente; o log e o texto da falha de início citam a chave. Parar e perguntar se: Ocorrer em agente com login claude.ai válido.
- **K15**. Quando: Sem uso do navegador, a flag custar mais de 5 mil tokens em um chat novo. Então: Reportar ao dono com a medida. Parar e perguntar se: Não mudar o padrão por conta própria.
- **K16**. Quando: `CHAT_CLI_PATH` ou o `cmd` do agente usar um executável diferente do terminal. Então: Documentar que os dois devem ter a mesma versão. Parar e perguntar se: Exigir editar o manifesto.

## Suposições adotadas

- O Chrome vem ligado em toda instalação, nos chats com pessoa; só a chave `CHAT_CHROME_ENABLED` desliga, e não há botão na tela.
- Desligar na chave geral ou na do agente vence.
- Com dois ou mais navegadores, pergunta e cartão podem ser dois toques, também em "permitir tudo". O cartão é a única garantia por código.
- Escolha e liberação valem enquanto o processo do chat viver; após 30 minutos parado são pedidas de novo.
- Duas janelas, ou perfis do Chrome sem a extensão conectada, não contam como dois navegadores (inferência).
- O executor de automações por terminal fica fora do escopo e não foi verificado.
- As fases saem no mesmo PR; a flag do Chrome nunca vai sem o controle de aprovação e a negação em automações.

## Riscos

- Com a liberação, o agente pode chegar à tela do TaskNexus por um link, um redirecionamento ou uma aba já aberta, e ali ligar "Liberar tudo" ou aprovar os próprios pedidos; `computer` não informa o endereço da aba. Mitigação: abrir o endereço direto pede cartão; aviso no botão e na documentação. Aceito pelo dono na resposta à D1.
- Clique irreversível ou instrução maliciosa escrita em uma página; depois da liberação, o clique passa sem cartão. Mitigação: Liberação explícita e limitada; JavaScript e envio de arquivo sempre com cartão. Aceito pelo dono na resposta à P1.
- Só um navegador por conta foi visto; o comportamento com dois não foi verificado. Mitigação: Validação obrigatória com dois antes do merge (K5).
- O pedido de aprovação foi comprovado com a listagem e a seleção de navegadores, não com ações na página. Mitigação: Validação manual e contingência K7.
- A ferramenta pode se ligar a outro navegador sem erro nem nova listagem. O TaskNexus também não sabe de um navegador conectado depois da última listagem. Mitigação: Teste de queda do navegador e contingência K4.
- Com um só navegador listado, ele pode estar em outro computador da mesma conta, e em "permitir tudo" não há cartão. Mitigação: O agente diz o nome antes de agir (CA04). Aceito.
- Iniciar com `--chrome` em outro perfil reescreve o registro de ligação do Chrome, e o último a iniciar vence. Efeito prático não observado; pasta apagada e versões diferentes da CLI não foram testadas. Mitigação: O TaskNexus não mexe no registro; contingências K12, K13 e K16.
- Mais agentes alcançam navegadores logados, cada um na sua conta, e conversas já em "permitir tudo" ganham o Chrome no próximo início. Mitigação: O controle vale para todos, há chave por agente, e as notas da versão citam o caso.
- Agente com endpoint próprio e perfil logado pode conectar o Chrome, e o conteúdo das páginas vai para esse endpoint. Mitigação: Documentar (T6b); desligar pela chave do agente.
- O TaskNexus não autentica quem acessa: quem alcança a porta também pode aprovar ações no navegador. Mitigação: Citar na documentação da chave. Essa pessoa já alcança o terminal hoje.
- Cada chat com Chrome tem um processo de servidor próprio e pode consumir mais contexto e memória; nada disso foi medido. Mitigação: Medir na T9; contingência K15.
- Selecionar um navegador pode mudar a última escolha do perfil e afetar o terminal (inferência). Mitigação: Nenhum teste automatizado chama `select_browser`; avisar o dono antes da validação.
- O agente pode afirmar "neste computador" errado, porque `isLocal` só indica o mesmo sistema operacional. Mitigação: Usar `onThisComputer` quando vier (não veio na sonda) e, sem ele, não afirmar.
- A ferramenta sugere ao agente uma opção que chama `switch_browser`, que o TaskNexus nega. Mitigação: Orientar o agente a omitir a opção; a negação ensina a listar e usar `select_browser`.
- Evitar o Playwright depende só da orientação dada ao agente. Mitigação: Verificação manual em CA02 e CA05.
- Se o início com o Chrome estourar o tempo, a abertura demora até 65 s a mais e o chat fica sem Chrome até o processo do chat ser substituído. Mitigação: Aviso com o caminho: chat novo, ou "Abrir no terminal" e depois "Abrir no chat" (também após 30 minutos parado); motivo no log; contingência K14.
- macOS e Linux não foram verificados, WSL não é suportado segundo a documentação, e uma máquina sem a extensão nunca foi testada. Mitigação: Registrar no PR e documentar.
- Quem desligou o Chrome nas configurações da própria CLI ainda o terá no chat, porque a flag pede a conexão (inferência). Mitigação: Documentar junto da chave. Aceito.
- A instrução gerada por `/chrome` pode ser importada como fala do usuário na ida ao terminal e volta. Mitigação: Impacto baixo, aceito.
- Um cartão antigo convertido em recusa aparece como "permitido" no registro da tela. Mitigação: O modelo recebe o motivo. Caso raro, aceito.

## Estratégia de testes

- Unitário: veredito em tabela (modos, estados, ferramentas), transições do estado da escolha, elegibilidade em tabela (agente com id, nome e diretório arbitrários, automação, chave geral e do agente), valores da chave, estados de `/chrome` e negação em automações (`approve_all` e `tool_list` com a ferramenta listada).
- Integração com motor falso: cartão, recusa, liberação e revogação; um só navegador sem cartão; "permitir tudo" com 2 navegadores; queda do escolhido; segundo navegador que aparece depois; cartão antigo aprovado após troca.
- Integração: início sem o Chrome após falha (chat novo e retomado, nas duas ordens de degradação), sem repetição em conector exposto, retomada recusada ou início cancelado; erro real quando a tentativa sem a flag também falha; `no-chrome` com `CLAUDE_CODE_ENABLE_CFC`; automação sem Chrome; `/chrome` direto, com texto, pela fila, com servidor ausente até o fim do prazo e com leitura travada; falha, listagem ilegível, novo cartão e sucesso sem laço.
- Leitor da listagem: JSON puro, texto antes e depois, dois blocos, campo "em uso" ausente, lista vazia, ilegível e nomes repetidos.
- Tela: nomes no cartão; botão e dica novos no cartão e na folha; botão ausente no modo de planejamento, para JavaScript e no cartão de seleção.
- Borda: navegador desconhecido, lote malformado ou aninhado, endereço `javascript:` ou `file:`, subagente e falha do retorno da seleção (fica bloqueado).
- Contrato: rodar com ambiente limpo e o perfil corrente, conforme o cabeçalho do arquivo de teste.
- Validação 1: dois navegadores e escolha salva (CA03, também em "permitir tudo"), troca (CA06) e conferência do retorno da seleção.
- Validação 2: ação de página a partir do tablet, com cartão, com liberação e em "permitir tudo"; ver se a extensão pede permissão por site no computador.
- Validação 3: envio de arquivo com cartão e em "permitir tudo".
- Validação 4: recusar o cartão e conferir a página; console e rede só após aprovação.
- Validação 5: fechar o navegador escolhido com outro conectado; a ação não pode ir para o outro.
- Validação 6: segundo perfil (CA17), agente sem login, agente só com `ANTHROPIC_BASE_URL`, três chats ao mesmo tempo e medição de contexto, processos, memória e tempo de abertura.
- Manual, ferramenta real: CA01, CA02, CA04, CA05, CA07 (com e sem processo vivo) e CA11.

## Verificação

- `cd backend && .venv/Scripts/python.exe -m pytest -q`
- `cd backend && CHAT_SDK_CONTRACT=1 .venv/Scripts/python.exe -m pytest -q tests/test_chat_sdk_contract.py`
- `cd frontend && npm test`
- `cd frontend && npm run build`
