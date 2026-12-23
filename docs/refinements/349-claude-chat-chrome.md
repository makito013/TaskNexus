# Card 349: Chat do Claude usa o Chrome com aprovação e escolha de navegador

O chat com pessoa passa a ter o Claude in Chrome, como o terminal, com aprovação própria do TaskNexus para as ações no navegador. Quando a listagem mostrar dois ou mais navegadores, nenhuma ação acontece antes de você aprovar um cartão com o navegador escolhido e os demais. Automações continuam sem navegador.

Status: **aguardando respostas do dono** (P1 e P2), em 2026-12-23. Nada implementado. Plano provisório nas opções recomendadas.

## O quê

- Chat com pessoa, em agente elegível, com as ferramentas do Claude in Chrome. Se o Chrome não puder ser usado, o chat abre normalmente e avisa.
- Com dois ou mais navegadores listados, cartão de seleção obrigatório antes de qualquer ação, mesmo em "permitir tudo". O agente é orientado a perguntar antes qual usar, mas essa pergunta não é garantida.
- Fora de "permitir tudo", as ações no navegador pedem aprovação. A forma dessa aprovação depende da pergunta P1.
- Digitar `/chrome` no chat traz o estado da conexão e os navegadores, ou o aviso de que está indisponível.
- Automações executadas pelo chat têm toda chamada ao Chrome negada.

## Por quê

Pelo chat, o Claude não acessa o Chrome como no terminal: a sessão do chat não carrega o Claude in Chrome, e a provável saída é recorrer a outro navegador automatizado (não reproduzido). O pedido é usar o navegador já logado e escolher qual quando houver mais de um. Como esse navegador tem as sessões logadas do dono e há ações irreversíveis, a aprovação não pode depender só do comportamento interno da ferramenta de linha de comando.

## O que foi verificado

- A sessão do chat não carrega o servidor `claude-in-chrome`; com a flag `--chrome` ele carrega e conecta, com 20 ferramentas.
- A listagem de navegadores executou sem pedir aprovação, por isso o TaskNexus precisa de um controle próprio.
- Um controle próprio que pede aprovação funcionou nos modos `default`, `acceptEdits` e `plan`, e em subagente, testado só com a listagem.
- Não verificado: comportamento com dois ou mais navegadores, texto após a seleção e aprovação de ações em página.

## Perguntas em aberto

### P1 (bloqueante)

Quando o chat não está em "permitir tudo", como você quer aprovar o que o Claude faz no seu navegador? Envios, compras e exclusões podem ser feitos com um simples clique. Assumi a opção B até você responder.

- A) Um cartão a cada ação. É o mais seguro e pede muitos toques, principalmente no tablet. Saem o botão de liberação, seu rótulo e sua dica.
- B) O cartão também oferece "Permitir o navegador nesta conversa". Depois disso, ler, navegar, clicar, digitar e lotes só com essas ações passam sem cartão, inclusive um clique que envia, compra ou exclui. Executar JavaScript, enviar arquivo e gravar GIF continuam pedindo cartão. A liberação cai se o navegador mudar, se você limpar a conversa ou depois de 30 minutos parado. No modo de planejamento ela não vale.

Recomendação: B. Um cartão por clique torna o uso no tablet inviável. Se não puder haver envio ou exclusão sem aprovação, escolha A.

### P2 (bloqueante)

Quais agentes devem ter o Chrome no chat? O computador guarda um único registro de ligação com o Chrome, e usar outro perfil do Claude pode mudar para onde ele aponta (não testado). Assumi a opção A até você responder.

- A) Só os agentes do perfil padrão do Claude. Os que usam outro diretório de configuração ficam sem Chrome no chat e recebem um aviso.
- B) Incluir também os agentes de outros perfis com login claude.ai. Exige uma investigação antes, para conferir se o Chrome do terminal e do chat não passam a apontar para o perfil errado. O plano atual não cobre essa opção.

Recomendação: A, para não arriscar o Chrome que já funciona no terminal. Agentes sem login claude.ai ficam sem Chrome nas duas opções.

### A1

Com dois ou mais navegadores, escolher pode custar dois toques (responder à pergunta, se o agente a fizer, e aprovar o cartão), também em "permitir tudo". Isso é aceitável?

- A) Sim, o cartão sempre aparece.
- B) A resposta à pergunta dispensa o cartão.

Recomendação: A, porque o cartão é a única garantia e a escolha acontece poucas vezes.

### A2

Você consegue conectar dois navegadores à mesma conta para os testes manuais? Só um foi visto até agora. Isso não impede começar, mas impede juntar o código ao principal (merge). Os testes também precisam do seu aceite, porque escolher um navegador pode mudar a última escolha usada pelo terminal.

- A) Sim, consigo e autorizo os testes.
- B) Não agora: o código fica pronto e o PR aberto.

Recomendação: A.

## Onde

- `backend/app/chat/browser.py` (criar): Regra pura do navegador: ferramentas liberáveis, estado da escolha, veredito, leitura da listagem, elegibilidade e textos.
- `backend/app/chat/permissions.py` (alterar): Negar o Chrome em automações antes de qualquer atalho de aprovação; novo motivo de aprovação.
- `backend/app/chat/engine.py` (alterar): Opção para ligar o Chrome, chamadas de retorno do navegador e marcação de início cancelado.
- `backend/app/chat/sdk_engine.py` (alterar): Passar a flag do Chrome e registrar os controles antes e depois de cada chamada ao navegador.
- `backend/app/chat/runtime.py` (alterar): Estado da escolha, cartões, liberação, limpeza no `/clear` e expansão do `/chrome`.
- `backend/app/chat/service.py` (alterar): Ligar o Chrome conforme a elegibilidade, orientar o agente e tentar de novo sem o Chrome se o início falhar.
- `backend/app/chat/config.py` (alterar): Chave `CHAT_CHROME_ENABLED` para desligar o recurso.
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

## Regras do controle de navegador

### Regra final do gate (`browser_verdict`, de cima para baixo)

Vale no `PreToolUse` e é reavaliada em `_can_use_tool`, sempre **antes** de `full_access_allows`. Em automação nem chega aqui: `unattended_verdict` nega o prefixo antes.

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
- `navigate` só é liberável com URL `http(s)`, sem esquema, `back` ou `forward`. `javascript:`, `file:` e qualquer outro esquema pedem cartão; normalizar espaços, caracteres de controle e maiúsculas antes de testar, e na dúvida pedir cartão.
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

- `ChatSpec.chrome: bool = False`. `True` passa `--chrome` num único `extra_args` junto com `strict-mcp-config`; `False` não passa flag.
- `EngineCallbacks`:
  - `browser_gate(tool_name, tool_input, agent_id) -> (verdict, reason)`, padrão `deny`; matcher `mcp__claude-in-chrome__.*`, `on_failure="block"`;
  - `browser_result(tool_name, tool_input, tool_response) -> str | None` (`PostToolUse` de listagem e seleção; o retorno vira `additionalContext`);
  - `browser_failure(tool_name)` (`PostToolUseFailure` do prefixo).
- Hooks do navegador: registrados só em chat não automático, mesmo com `chrome` falso.
- Elegibilidade: `naming.claude_config_dir(agent)` igual a `~/.claude` (caminhos normalizados), `CHAT_CHROME_ENABLED` e `unattended is None`.
- Evento `permission.request` (campos aditivos): `reason: "browser_action"`, `allow_session`, `browser_name`, `other_browser_names`.
- `decide` com `scope="session"` em ferramenta do navegador: tratado antes de `build_decision`; allow **sem** `updated_permissions`; se não liberável, em `plan` ou cartão de seleção, `scope_not_allowed`.
- Repetição sem a flag: só quando `spec.chrome` e o erro for `SpawnFailed` com `reason == "process_error"` ou `ResumeFailed`. Lista positiva: `connector_exposed`, `cli_not_found` e os demais sobem como hoje. Registra o motivo no log e troca o prompt pelo aviso. Laço com **no máximo uma degradação de cada tipo, em qualquer ordem** (`strict_mcp=True` e `chrome=False`), sempre a partir do spec corrente e mantendo as condições atuais do `strict_mcp`: o Chrome pode falhar primeiro e a tentativa sem ele dar `connector_exposed`. Se não houver mais degradação, sobe o erro real.
  - `runtime.py:589` também usa `process_error` para "start cancelled", que não pode gerar nova tentativa: marcar com uma subclasse (`StartCancelled`, mesmo `reason`), sem comparar o texto. Pelo código, só chega ao `service` se a tarefa dona for cancelada por fora. Um encerramento pedido durante a abertura não cancela essa tarefa (`manager.py`): a repetição pode ocorrer e o processo é fechado em seguida.
- Prompt (inglês, somado ao texto de `with_keep_running_instruction`, só em chat com pessoa): preferir `claude-in-chrome` ao Playwright para o navegador do usuário; listar antes; com dois ou mais, perguntar com AskUserQuestion, sem oferecer opção que chame `switch_browser` (com mais de quatro, citar todos no texto); com um, dizer qual é; com zero, explicar como conectar; aba nova; não afirmar "neste computador" só por `isLocal` (usar `onThisComputer` quando vier); ferramentas ausentes, avisar.
- `additionalContext` da listagem com dois ou mais, calculado **depois** de atualizar o estado: sem escolha válida, "ask the user before selecting; do not offer switch_browser"; com escolha válida, informa qual navegador continua em uso e não pede nova pergunta (outro `select_browser` derrubaria a liberação).

## Tarefas


### Fase 0: sonda

- **T0** (P): Com dois navegadores e o aceite do dono, listar, selecionar e listar por um script descartável fora do repositório, registrando só textos e campos, sem identificadores. Exige um turno curto de modelo. Sem aceite ou sem dois navegadores, pular e seguir com as regras do plano; o merge continua bloqueado (K5).

### Fase 1: navegador seguro no chat

- **T1** (P): Teste de contrato: o controle antes da ferramenta dispara e o de depois entrega a listagem no formato esperado. Nenhum teste automatizado chama `select_browser`.
- **T2** (G): Regra pura: lista fechada de ações liberáveis, endereços e lotes, estado da escolha (confirmar, manter, derrubar, reconferir), veredito, leitor tolerante da listagem, elegibilidade e textos. As regras completas estão em "Regras do controle de navegador". Depende de T0.
- **T3** (P): Negar as ferramentas do Chrome em automações antes do atalho de aprovar tudo, com código próprio de negação, e criar o motivo `browser_action`. Depende de T2.
- **T4** (M): `ChatSpec.chrome`, chamadas de retorno do navegador, argumento único da linha de comando e controles antes, depois e na falha das ferramentas do Chrome. Depende de T1, T2.
- **T5** (G): Estado da escolha no runtime; veredito do navegador antes do "permitir tudo"; liberação por conversa; recusa de cartão antigo após troca; limpeza no `/clear`; campos novos no evento de permissão. Depende de T2.
- **T6** (M): Ligar o Chrome por elegibilidade, orientar o agente ou avisar indisponibilidade, e repetir o início sem o Chrome nas falhas previstas, sem repetir em conector exposto nem em início cancelado. Depende de T4, T5.

### Fase 2: tela e /chrome

- **T7** (P): Comando `/chrome`, sozinho ou com texto depois, enviado direto ou pela fila. O registro guarda o que foi digitado; automações não expandem. Com o Chrome desligado, a instrução é avisar que está indisponível. Depende de T2, T4.
- **T8** (M): Cartão de seleção com o nome escolhido e os outros (ou aviso de nome não confirmado). Só para o navegador: botão "Permitir o navegador nesta conversa" e dica "Vale para este navegador, até a conversa ficar parada ou você trocar de navegador". Depende de T5.
- **T9** (M): Validação manual com o dono e navegadores reais (ver estratégia de testes). Avisar antes: selecionar muda a última escolha do perfil (inferência). Depende de T6, T7, T8.

## Critérios de aceitação

- [ ] **CA01**: Em um chat novo com o agente `claude`, o status dos servidores mostra `claude-in-chrome` conectado.
- [ ] **CA02**: Ao pedir "abra tal página no meu Chrome", a aba abre no navegador logado e nenhuma ferramenta do Playwright é chamada. Verificação manual, sem bloqueio por código.
- [ ] **CA03**: Com dois navegadores e uma escolha salva, reprova se alguma ação ocorrer sem cartão de seleção aprovado, ou em navegador diferente do aprovado. A pergunta com a lista é o comportamento esperado, conferido em 3 conversas novas e registrado como "x de 3", sem reprovar por si só.
- [ ] **CA04**: Com um só navegador, não há pergunta e a resposta cita o nome dele.
- [ ] **CA05**: Com zero navegadores, a resposta informa isso e orienta a conexão, sem abrir navegador pelo Playwright. Verificação manual, sem bloqueio por código.
- [ ] **CA06**: "Troque de navegador" leva a novo cartão de seleção antes de qualquer ação no novo. A apresentação das opções em pergunta é esperada, não garantida.
- [ ] **CA07**: Digitar `/chrome` e apertar Enter, com o processo do chat vivo e sem ele, resulta em resposta sobre o navegador, sem erro.
- [ ] **CA08**: Nos modos `default`, `acceptEdits` e `plan`, ler página, console ou rede, navegar, clicar, digitar, executar JavaScript ou enviar arquivo não acontece antes da aprovação no cartão ou de liberação vigente (em `plan` pode ser simplesmente negado).
- [ ] **CA08b**: Só se P1 for B: após a liberação, ler, navegar, clicar, digitar e lotes só com essas ações não geram cartão; JavaScript, envio de arquivo, GIF e lote com outra ação geram; em outra conversa o cartão volta.
- [ ] **CA09**: Recusar o cartão deixa a página inalterada.
- [ ] **CA10**: Em "permitir tudo", as ações executam sem cartão; com dois ou mais navegadores, o cartão de seleção continua aparecendo.
- [ ] **CA11**: Um chat de agente sem login claude.ai (ou com login inválido simulado) abre e responde; um pedido de navegador recebe aviso de indisponibilidade.
- [ ] **CA12**: Uma automação em `approve_all` e outra em `tool_list` não têm ferramentas `mcp__claude-in-chrome__*`, ou têm toda chamada negada.
- [ ] **CA13**: Os testes atuais do backend passam e o chat continua com os servidores MCP que já usa, sem conectores claude.ai expostos.

## Fora de escopo

- Reproduzir o menu `/chrome` do terminal (configuração, reconexão, ligado por padrão).
- Seletor fixo de navegador na interface, se a escolha na conversa atender.
- Instalar ou parear a extensão pelo TaskNexus.
- Agentes Codex e o terminal do TaskNexus, que já funciona.
- Chrome em automações. O executor de automações por terminal não foi verificado.
- Remover ou reconfigurar o Playwright.
- Controlar o navegador do tablet que acessa o TaskNexus: o alcance é o dos navegadores com a extensão conectada à conta.

## Contingências pré-autorizadas

- **K1**. Quando: Na sonda ou na validação 1, nem o texto de sucesso nem a indicação de "em uso" confirmarem o navegador aprovado. Então: Confirmar quando todas valerem: cartão aprovado; retorno sem erro nem texto de falha; navegador na listagem seguinte; nenhum outro marcado como em uso. Parar e perguntar se: Outro vier marcado como em uso, ou a ação de teste ocorrer no navegador errado.
- **K2**. Quando: A listagem de navegadores vier ilegível. Então: Já incorporada ao plano (T2, T5): cartão sem nome, com aviso; confirmação só pelo texto de sucesso. Parar e perguntar se: A listagem real com 2 navegadores for ilegível: corrigir o leitor antes do merge.
- **K3**. Quando: O texto de sucesso da seleção for diferente do esperado. Então: Atualizar a constante e o teste com o texto observado, sem identificadores. Parar e perguntar se: O mesmo texto servir para sucesso e falha.
- **K4**. Quando: O navegador cair (uma ferramenta do Chrome falhar). Então: Já incorporada ao plano (T2, T4): marcar a escolha para reconferir e exigir nova listagem. Parar e perguntar se: A validação 5 mostrar ação indo para outro navegador.
- **K5**. Quando: Não houver dois navegadores para validar. Então: Concluir código e testes e deixar o PR aberto. Parar e perguntar se: Não fazer merge nem declarar RF03 (escolha entre navegadores) atendido.
- **K6**. Quando: `claude-in-chrome` aparecer no status dos servidores sem a flag. Então: Passar `no-chrome` somente quando `CLAUDE_CODE_ENABLE_CFC` estiver no ambiente efetivo. Parar e perguntar se: Aparecer sem a variável: a ferramenta mudou o padrão.
- **K7**. Quando: Na validação 2, uma ação executar sem cartão fora de "permitir tudo" e sem liberação. Então: Desligar com `CHAT_CHROME_ENABLED=0`. Parar e perguntar se: Sempre; sem contorno.
- **K8**. Quando: A mensagem for `/chrome` seguido de texto. Então: Já incorporada ao plano (T7): enviar a instrução mais o pedido; `/chrome-browser` e outros nomes não mudam.
- **K9**. Quando: O card 423 entrar antes e alterar os mesmos arquivos do chat. Então: Fazer rebase e rodar de novo os testes do chat. Parar e perguntar se: Conflito em `_can_use_tool`, `decide` ou `_build_options` que mude comportamento.
- **K10**. Quando: A extensão pedir permissão por site no computador. Então: Manter e orientar o agente a pedir a aprovação no computador. Parar e perguntar se: A chamada ficar presa sem erro nem retorno.
- **K11**. Quando: O envio de arquivo (`file_upload`) for recusado mesmo em "permitir tudo". Então: Registrar como limitação, sem contornar.

## Suposições adotadas

- P1: opção B, ainda sem resposta.
- P2: opção A, ainda sem resposta.
- Com dois ou mais navegadores, pergunta e cartão podem ser dois toques, também em "permitir tudo". O cartão é a única garantia por código.
- Escolha e liberação valem enquanto o processo do chat viver; após 30 minutos parado são pedidas de novo.
- O Chrome vem ligado nos chats com pessoa; só `CHAT_CHROME_ENABLED=0` desliga.
- O executor de automações por terminal fica fora do escopo e não foi verificado.
- As fases saem no mesmo PR; a flag do Chrome nunca vai sem o controle de aprovação e a negação em automações.

## Riscos

- Clique irreversível ou instrução maliciosa escrita em uma página. Mitigação: Liberação explícita e limitada; JavaScript e envio de arquivo sempre com cartão. Se P1 for B, o clique continua coberto pela liberação.
- O texto após escolher o navegador e a indicação de qual está em uso nunca foram observados; se nada confirmar a escolha, as ações ficam bloqueadas. Mitigação: Sonda (T0) e contingências K1 e K3.
- O pedido de aprovação só foi comprovado com a listagem de navegadores, não com ações na página. Mitigação: Validação manual e contingência K7.
- A ferramenta pode se ligar a outro navegador sem erro nem nova listagem. O TaskNexus também não sabe de um navegador conectado depois da última listagem. Mitigação: Teste de queda do navegador e contingência K4.
- Selecionar um navegador pode mudar a última escolha do perfil e afetar o terminal (inferência). Mitigação: Nenhum teste automatizado chama `select_browser`; avisar o dono antes da validação.
- O agente pode afirmar "neste computador" errado, porque `isLocal` só indica o mesmo sistema operacional. Mitigação: Usar `onThisComputer` quando vier e, sem ele, não afirmar.
- A ferramenta sugere ao agente uma opção que chama `switch_browser`, que o TaskNexus nega. Mitigação: Orientar o agente a omitir a opção; a negação ensina a listar e usar `select_browser`.
- Evitar o Playwright depende só da orientação dada ao agente. Mitigação: Verificação manual em CA02 e CA05.
- Se o início com o Chrome estourar o tempo, a abertura demora até 60 s a mais e o chat fica sem Chrome até o processo reiniciar. Mitigação: Aviso ao agente e registro do motivo no log.
- Com `CLAUDE_CODE_ENABLE_CFC` no ambiente, o Chrome é carregado mesmo sem a flag e pode registrar a ligação com o navegador. Mitigação: Chamadas negadas pelo TaskNexus; contingência K6.
- A instrução gerada por `/chrome` pode ser importada como fala do usuário na ida ao terminal e volta. Mitigação: Impacto baixo, aceito.
- Um cartão antigo convertido em recusa aparece como "permitido" no registro da tela. Mitigação: O modelo recebe o motivo. Caso raro, aceito.

## Estratégia de testes

- Unitário: veredito em tabela (modos, estados, ferramentas), transições do estado da escolha, elegibilidade e negação em automações (`approve_all` e `tool_list` com a ferramenta listada).
- Integração com motor falso: cartão, recusa, liberação e revogação; "permitir tudo" com 2 navegadores; queda do escolhido; segundo navegador que aparece depois; cartão antigo aprovado após troca.
- Integração: início sem o Chrome após falha (chat novo e retomado, nas duas ordens), sem repetição em conector exposto nem em início cancelado; falha, listagem ilegível, novo cartão e sucesso sem laço; automação sem Chrome; `/chrome` direto, com texto e pela fila.
- Leitor da listagem: JSON puro, texto antes e depois, dois blocos, campo "em uso" ausente, lista vazia, ilegível e nomes repetidos.
- Tela: nomes no cartão; botão e dica novos no cartão e na folha; botão ausente no modo de planejamento, para JavaScript e no cartão de seleção.
- Borda: navegador desconhecido, lote malformado ou aninhado, endereço `javascript:` ou `file:`, subagente e falha do retorno da seleção (fica bloqueado).
- Contrato: rodar com ambiente limpo, conforme o cabeçalho do arquivo de teste.
- Validação 1: dois navegadores e escolha salva (CA03, também em "permitir tudo"), troca (CA06) e conferência do retorno da seleção.
- Validação 2: ação de página a partir do tablet, com cartão, com liberação e em "permitir tudo"; ver se a extensão pede permissão por site no computador.
- Validação 3: envio de arquivo com cartão e em "permitir tudo".
- Validação 4: recusar o cartão e conferir a página; console e rede só após aprovação.
- Validação 5: fechar o navegador escolhido com outro conectado; a ação não pode ir para o outro.
- Manual, ferramenta real: CA01, CA02, CA04, CA05, CA07 (com e sem processo vivo), CA11 e medição do contexto.

## Verificação

- `cd backend && .venv/Scripts/python.exe -m pytest -q`
- `cd backend && CHAT_SDK_CONTRACT=1 .venv/Scripts/python.exe -m pytest -q tests/test_chat_sdk_contract.py`
- `cd frontend && npm test`
- `cd frontend && npm run build`
