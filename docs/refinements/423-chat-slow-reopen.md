# Card 423: Chat longo abre rápido e lista só subagentes ativos

Na V3, um chat longo passa a abrir rápido: o servidor omite o interior dos subagentes encerrados, a tela aplica a abertura em um lote e desenha só as últimas 50 mensagens. O contador e a lista de subagentes passam a mostrar somente os que estão rodando. Card 423.

Status: refinado em 2026-12-23. Nada implementado. Os tempos citados vêm de protótipo e simulação.

## O quê

- Fase 1: botão, lista e linha “trabalhando” contam só subagentes ativos (`running` e processo não parado); quem termina sai na hora.
- Fase 1: subagente retomado por `SendMessage` volta a ser registrado sob o pai original.
- Fase 2: a conversa abre no fim com as últimas 50 mensagens do usuário e do agente principal; o botão “Carregar mensagens anteriores” mostra o restante, sem rede.
- Fase 2: o interior de um subagente encerrado é buscado ao abrir o detalhe, com estados de carregando e erro.
- Entrega em um PR por fase, a Fase 1 primeiro.

## Por quê

Ver as últimas mensagens de um chat longo demora porque o tempo cresce com o log inteiro, e o que mais pesa são os eventos internos de subagentes (cerca de 23 dos 28 MB na maior conversa). Além disso, o contador e a lista de subagentes acumulam tudo o que já existiu, quando o que interessa é o que está rodando.

## Onde

- `backend/app/chat/normalizer.py` (alterar): Retomada de subagente volta a gravar `subagent.started` sob o pai original
- `backend/app/chat/runtime.py` (alterar): Semeia o mapa `task_id` → pai original ao iniciar o processo
- `backend/app/chat/store.py` (alterar): Leituras: mapa de tarefas, pais encerrados e interior de um subagente
- `backend/app/chat/service.py` (alterar): Filtro opcional do replay e leitura do interior
- `backend/app/chat/api.py` (alterar): Parâmetro `subagent_detail` no WS e rota do interior
- `backend/tests/test_chat_sdk_contract.py` (alterar): Prova opt-in da retomada no CLI real
- `backend/tests/test_chat_normalizer_subagents.py` (alterar): Retomada após fim, processo novo, repetição ignorada
- `backend/tests/test_chat_runtime_subagents.py` (alterar): Semente do mapa e aprovação do retomado
- `backend/tests/test_chat_store.py` (alterar): `first_task_parents` e leituras novas
- `backend/tests/test_chat_ws.py` (alterar): Equivalência, queda na abertura, rota do interior
- `backend/tests/fixtures/chat_replay_equivalence.json` (criar): Fixture única lida pelo pytest e pelo Vitest
- `frontend/src/services/chatSocket.js` (alterar): Parâmetro na abertura e adoção de `last_seq`
- `frontend/src/services/chatSocket.test.js` (alterar): URL antes e depois do `replay.complete`
- `frontend/src/services/chatApi.js` (alterar): `fetchSubagentEvents`
- `frontend/src/utils/chatEvents.js` (alterar): Reabrir entrada, `last_seq`, junção do interior
- `frontend/src/utils/chatEvents.subagents.test.js` (alterar): Retomada, junção e equivalência
- `frontend/src/layouts/v3/modules/chat/useChatSession.js` (alterar): Lote da abertura e busca do interior
- `frontend/src/layouts/v3/modules/chat/useChatSession.test.jsx` (alterar): Frames passam a terminar em `replay.complete`
- `frontend/src/layouts/v3/modules/chat/ChatScreen.jsx` (alterar): Definição de ativo, foco, estados sem trecho inicial
- `frontend/src/layouts/v3/modules/chat/ChatScreen.css` (alterar): Botão com um número e layout da janela
- `frontend/src/layouts/v3/modules/chat/ChatScreen.test.jsx` (alterar): Ajuste à abertura em lote
- `frontend/src/layouts/v3/modules/chat/chatLabels.js` (alterar): `activeSubagents` e textos da lista
- `frontend/src/layouts/v3/modules/chat/SubagentsPanel.jsx` (alterar): Só ativos, texto do vazio, foco
- `frontend/src/layouts/v3/modules/chat/SubagentDetail.jsx` (alterar): Estados de carregando, erro, vazio e parado
- `frontend/src/layouts/v3/modules/chat/MessageList.jsx` (alterar): Janela de desenho por âncora
- `frontend/src/layouts/v3/modules/chat/OlderMessages.jsx` (criar): Botão “Carregar mensagens anteriores” e “Início da conversa”
- `frontend/src/layouts/v3/modules/chat/bubbles/ToolChip.jsx` (alterar): Corpo montado só ao abrir
- `frontend/src/layouts/v3/modules/chat/chatWriteGuard.test.js` (alterar): `fetchSubagentEvents` entra em `READERS`
- `frontend/src/layouts/v3/modules/chat/SubagentsPanel.test.jsx` (alterar): Resumo e rótulo do botão mudam
- `frontend/src/layouts/v3/modules/chat/ChatScreen.subagents.test.jsx` (alterar): Só ativos
- `frontend/src/layouts/v3/modules/chat/ChatScreen.subagents.qa.test.jsx` (alterar): Só ativos

## Tarefas


### Fase 1

- **T1** (P): Prova no CLI real (teste opt-in, `haiku`, sessão nova): a retomada por `SendMessage` no mesmo processo envia `task_started`? Capturar as mensagens `task` antes do `Normalizer` e registrar `task_id`, `tool_use_id`, `description`, `is_backgrounded`, `task_type` e o pai do interior. Aplicar C7, C8 e C10.
- **T2** (M): Identidade única na retomada: `NormalizerState.original_parents`; tarefa encerrada ou `unresponsive` que recomeça limpa as marcas e emite `subagent.started` com o pai original, resolvido antes da guarda de `tool_use_id`; `store.first_task_parents`; runtime semeia o mapa antes de o processo subir, em `try` próprio. Conferir `_track_background_task` e `_subagent_of`. Aplicar C9. Depende de T1.
- **T3** (P): Reducer reabre a entrada em `onSubagentStarted`: `status` running, `endedAt` e `lastTool` nulos, `startedAt` da execução atual; na retomada, manter a descrição antiga. `background` conforme C9.
- **T4** (M): Uma definição de ativo (`activeSubagents`) para botão, painel e linha “trabalhando”. Botão com um número, `aria-label` “Subagentes: 2 rodando”, ausente sem ativos; vazio “Nenhum subagente rodando agora.”; o item de menu fica. O anunciador continua com a lista completa. Aplicar C11 e C5. Sai no mesmo PR da T2.
- **T5** (M): Foco e detalhe: só mover o foco se o item removido o tinha (guardado em `onFocus`) e `activeElement` é `body` ou nulo; título do painel com `tabIndex={-1}`; `closeSubagentDetail` segue a cadeia origem → botão de subagentes → menu (ou primeira linha → título). O detalhe continua aberto quando o subagente termina. Aplicar C12. Depende de T4.
- **T6** (P): Atualizar os testes da fase (resumo e rótulo do botão mudam). Depende de T3, T4, T5.

### Fase 2

- **T7** (M): Filtro do replay: `ended_subagent_parents(session_key, cutoff)` calculado uma vez por conexão; só `subagent_detail=active` liga; omite apenas `message.assistant` e `tool.result` desses pais; a posição avança nos omitidos; REST `/events` não muda. Ver C14.
- **T8** (M): Rota `GET /api/chat/sessions/{session_key:path}/subagent-events?parent_tool_use_id=X&since=N` com `{events, last_seq, has_more}`, teto de 1.000, a partir do primeiro `started`, leitura sob `_tx_lock`; 404 sem conversa, lista vazia para pai desconhecido, nunca 500. Cliente `fetchSubagentEvents`. Aplicar C13.
- **T9** (M): Junção no reducer (`local.subagent_interior`): não corta por `seq` nem altera `lastSeq`; une por `tool_use_id`; resultado já presente não é sobrescrito; estado aberto nunca vence resultado buscado; `denied`/`cancelled` preservados; ordem do log buscado e depois os itens ao vivo; ferramentas fora de `toolOrder`. Ferramenta sem resultado vira `cancelled` só em `completed`, `failed` e `stopped`. Aplicar C15 e C16. Depende de T8.
- **T10** (M): Busca e estados do detalhe: `interior[parent]` (loading, loaded, error) e `loadInterior`, disparado por efeito, uma vez por conversa carregada; zerar junto do `RESET_VIEW` e descartar resposta antiga; “não chamou nenhuma” só com `loaded`; com `tool_uses > 0` e busca vazia, “As ações deste subagente não estão disponíveis.”. Não acende “Novas ações ↓”. Aplicar C13 e C17. Depende de T9.
- **T11** (P): `connect(key, { subagentDetail: 'active' })`: parâmetro na URL até o primeiro `replay.complete`; socket e reducer adotam `lastSeq = max(lastSeq, frame.last_seq ?? 0)`. O monitor não passa a opção. Depende de T7.
- **T12** (M): Lote único na abertura e ligar o filtro: buffer local ao efeito, aplicado em uma ação no `replay.complete`, que sobrevive à queda; descarrega antes de `local.send`, `local.interrupt`, `local.decision` e em estado que não reconecta; trocar de conversa descarta. Só entra com T8, T9, T10 e T17 prontas. Depende de T10, T11, T17.
- **T13** (M): Auditar as suítes que usam `FakeWebSocket` (`useChatSession*`, `ChatScreen*`, `AppV3*` e `terminal/*`): enviar `replay.complete` onde o teste espera estado, sem afrouxar asserções. Criar um ajudante que envia os eventos seguidos de `replay.complete`. Depende de T12.
- **T14** (P): Tela sem o trecho inicial: `reconnecting` mantém o esqueleto; `offline`, `too_many_readers` e `forbidden` sem mensagens mostram o banner atual e “A conversa ainda não foi carregada.”. Aplicar C4, C18 e C19. Depende de T12.
- **T15** (P): Corpo do chip montado no primeiro `onToggle` e mantido; ajustar testes que leem o corpo fechado. Aplicar C20.
- **T16** (G): Janela de desenho e “Carregar anteriores”: âncora por id, 50 mensagens do usuário e do agente, páginas de 50, âncora fixada só com `live`, `key={sessionKey}`; cartão pendente com dona fora da janela vai para o fim e fica; `.v3-chat-thread` continua no contêiner rolável, com o `role="log"` dentro; restaurar a posição pelo primeiro item visível; inserir não puxa para o fim nem anima (remedir o FLIP); anúncio e foco. Título, vazio, fila e avisos leem o estado completo. Aplicar C3, C21 e C22.
- **T17** (M): Teste de equivalência filtrado × completo com fixture única (log completo e `seq` omitidos): o pytest prova que o WS omite exatamente esses; o Vitest compara os dois estados, sem reescrever o filtro em JS. Aplicar C23. Depende de T7, T9.
- **T18** (M): Medição de saída com script descartável, fora do repositório: build de produção em pasta temporária, instância separada em outra porta, cópia do banco pela API de backup do SQLite (apagada no fim), automações desligadas antes do boot. Mediana de 5 aberturas. Se passar de 2 s, ligar as reservas (um `send` por página só com `subagent_detail=active`; `toolsById` alterado no lugar no lote) e medir de novo. Aplicar C24. Depende de T13, T14, T15, T16.

## Critérios de aceitação

- [ ] **CA01**: Conversa com cerca de 10.000 eventos e 90 subagentes: até 2 s da abertura à última mensagem visível (desktop, rede local), e no máximo 1 s a mais que uma de 500 eventos.
- [ ] **CA02**: Ir a outro módulo e voltar à mesma conversa mostra o fim em até 1 s, nas mesmas condições.
- [ ] **CA03**: Trocar de conversa e voltar, e alternar chat ↔ terminal, cumprem o CA01.
- [ ] **CA04**: A conversa abre posicionada no fim.
- [ ] **CA05**: É possível chegar à primeira mensagem; carregar anteriores não duplica nem pula itens e mantém o trecho que estava sendo lido.
- [ ] **CA06**: Aprovação pendente, fila, subagente e shell ativos iniciados muito antes do fim aparecem após reabrir, com descrição e relógio corretos; o título não muda.
- [ ] **CA07**: Com 40 subagentes encerrados e 2 rodando, o contador mostra 2 e a lista tem 2 linhas.
- [ ] **CA08**: Quando um termina, sai da lista e o contador diminui sem recarregar.
- [ ] **CA09**: Sem ativos, o botão do cabeçalho some; o item de menu abre a lista vazia dizendo que não há nenhum rodando. Se o último terminar com a lista aberta, o foco não se perde.
- [ ] **CA10**: Voltar do detalhe de um subagente encerrado não deixa foco nem tela quebrados.
- [ ] **CA11**: O fim de cada execução é anunciado uma vez ao leitor de tela; um retomado é anunciado de novo ao terminar.
- [ ] **CA12**: “Ver subagente” na thread abre o detalhe de um encerrado, com as ações ou estado de carregamento, nunca “ainda não chamou nenhuma ferramenta” quando chamou.
- [ ] **CA13**: Com o processo parado, contador, lista e linha “trabalhando” não mostram ninguém.
- [ ] **CA14**: Uma queda de conexão não duplica nem perde mensagens; enviar e aprovar funcionam; o monitor continua mostrando o fim e recebendo ao vivo.
- [ ] **CP01**: “Últimas 50 ou menos” conta mensagens visíveis (usuário e agente principal), não eventos do log.
- [ ] **CP02**: Modo, modelo, turno em andamento e avisos vigentes aparecem como antes.
- [ ] **CP03**: Carregar anteriores não usa rede, então não há falha nem “Tentar de novo”; a tela e o envio continuam funcionando.
- [ ] **CP04**: Mensagem nova durante a leitura do histórico não puxa para o fim; “Novas mensagens ↓” continua funcionando.
- [ ] **CP05**: Itens antigos mostram o estado correto de ferramentas e subagentes (um que falhou nunca aparece como em execução).
- [ ] **CP06**: Carregar anteriores é acessível por teclado, anuncia a conclusão e não leva o foco para fora do trecho.
- [ ] **CP07**: Se o subagente termina com o detalhe aberto, o detalhe continua aberto e mostra o estado final.
- [ ] **CP08**: Se a busca do interior falhar, o detalhe mostra erro com “Tentar de novo”, e dá para voltar.

## Fora de escopo

- Histórico ou filtro de subagentes encerrados (o acesso fica pelo chip na thread).
- Apagar, compactar ou resumir o histórico no banco.
- Manter várias conversas em memória.
- Terminal (codex, agy, shell), V1 e V2.
- Contagem de shells, mudanças no que o subagente faz, parar ou responder subagente.
- Meta numérica de tempo para celular e tablet.
- Paginação da cauda no servidor (só registrar o gatilho: acima de 2 s com as reservas, ou mais de cerca de 6.000 eventos fora do interior).

## Contingências pré-autorizadas

- **C1**. Quando: Ao criar a branch. Então: `git fetch` e partir de `origin/main`, nunca do `main` local (4 commits atrás, #73 a #76, que mudam `normalizer.py`, `runtime.py`, `service.py`, `store.py` e `ChatScreen.jsx`). Localizar trechos pelo nome da função, não pela linha. Preservar `released_shells`/`holding_shells` e `chatTitle(row, …)`. Parar e perguntar se: Algum desses arquivos mudou de novo a ponto de uma função citada no plano não existir.
- **C2**. Quando: O critério de +500 ms (Analista/PO) divergir do de +1 s (Arquiteto/TL). Então: Vale +1 s, também para o QA. Os limites de 2 s e de 1 s ficam. RNF01 vale na redação do Arquiteto.
- **C3**. Quando: O Designer, o CP03 ou o CP06 pedirem carregando, erro ou “sem conexão” em “Carregar anteriores”. Então: Não implementar: não há rede. Fica só o anúncio de conclusão. Carregando e erro existem apenas no detalhe do subagente.
- **C4**. Quando: A conexão parar num estado que não reconecta e o lote parcial tiver trazido mensagens. Então: Mostrar as mensagens. “A conversa ainda não foi carregada.” só aparece sem nenhuma.
- **C5**. Quando: Surgir dúvida sobre a regra extra de anúncio do Designer (“só quem foi visto rodando”). Então: Manter o `SubagentsAnnouncer` como está; ele já trata como história o que chega junto com o fim do replay.
- **C6**. Quando: Procurar o “Ver subagente” do chip de `SendMessage` para remover (ADR-02). Então: Nada a fazer: ele nunca existiu, pois o chip exige `SPAWNING_TOOLS`.
- **C7**. Quando: A prova parar em `permission.request` de `SendMessage`. Então: Aprovar o pedido pelo próprio teste, em segundo plano, e esperar pelos eventos `task` da retomada, não só por `turn.ended`. Teto de 3 execuções com `haiku`. A T2 segue, pois vale para processo novo. Parar e perguntar se: O modelo não chamar `SendMessage` nas 3 execuções ou não houver CLI: parar a prova e registrar “não comprovado”.
- **C8**. Quando: Ao obter o resultado da prova. Então: Mesmo `task_id` com `task_started`: T2 completa. Nenhum `task_started`: T2 e limitação registrada. Parar e perguntar se: A retomada vier com `task_id` novo, ou o interior chegar sob o id do `SendMessage`: a identidade única do ADR-02 deixa de valer.
- **C9**. Quando: O `task_started` da retomada trouxer (ou não) `is_backgrounded`. Então: Presente: usar em `tasks[task_id]` e no evento, e no reducer a entrada com `endedAt` adota o valor do evento, em vez do “ou” atual. Ausente: manter o valor original nos dois lados e fazer `_track_background_task` usar o mesmo, pois ele lê o dado cru antes do normalizador.
- **C10**. Quando: A prova mostrar o `task_notification` da 1ª execução chegando depois do novo `task_started`. Então: Não seguir: esse fim encerraria a execução nova. Se chegar antes (ordem já observada), nenhuma proteção extra. Parar e perguntar se: Parar e reportar com a sequência capturada.
- **C11**. Quando: `process === 'stopped'` e uma entrada ainda estiver `running`. Então: Derivar uma vez `running` → `stopped`, sem `endedAt`, e passar o resultado a `subagentLinks.byId`, ao detalhe e ao cartão. O `SubagentsAnnouncer` continua com a lista crua.
- **C12**. Quando: `target.row` não for encontrado no efeito de foco. Então: Primeira linha; senão o título do painel. Colocar a alternativa no efeito, porque `toggleSubagents` usa o mesmo caminho de `closeSubagentDetail`.
- **C13**. Quando: `has_more` for verdadeiro na rota do interior. Então: Continuar com `since` igual ao `seq` do último evento recebido, nunca com `last_seq`. `last_seq` mantém o sentido da rota `/events`. Página vazia encerra o laço.
- **C14**. Quando: A conexão cair durante a abertura e o interior de um subagente ficar parcial. Então: Não corrigir no filtro. É esperado, pois os encerrados são recalculados a cada conexão; o detalhe sempre busca.
- **C15**. Quando: `local.subagent_interior` chegar para um pai fora de `subagents.byId`. Então: Devolver o mesmo estado; `patchSubagent` criaria um subagente fantasma em `running`.
- **C16**. Quando: O status do subagente for `unresponsive`. Então: Não marcar ferramentas sem resultado como `cancelled` (ele pode estar vivo). Para `completed`, `failed` e `stopped`, marcar.
- **C17**. Quando: O detalhe estiver carregando ou em erro e já houver itens. Então: Manter os chips e mostrar o texto de carregando, ou o erro com “Tentar de novo”, acima deles. Omitir chip sem `name` enquanto o estado não for `loaded`. Sem itens, só o texto.
- **C18**. Quando: O trecho inicial ainda não chegou (`reconnecting`, `offline`, `forbidden`, `too_many_readers`). Então: `Composer` com `loading`, como em `connecting`; o rascunho é preservado.
- **C19**. Quando: Criar o estado “A conversa ainda não foi carregada.”. Então: Incluí-lo na condição passada a `useStickToEnd`, senão o fim da conversa some ao abrir o teclado do iPad.
- **C20**. Quando: Um teste ler o corpo do chip logo após o clique. Então: Usar `findBy`/`waitFor` (no jsdom instalado o `toggle` é assíncrono). Rodar também `ToolChip.openFile.test.jsx` e `monitor/ChatPanel.test.jsx`.
- **C21**. Quando: Precisar achar no DOM a primeira mensagem visível ou dar foco à antiga primeira. Então: Acrescentar `data-item-id` às linhas da thread. Não reaproveitar `data-flip-id`.
- **C22**. Quando: Acima da âncora só houver avisos ou divisores, ou a conversa tiver menos de 50 mensagens. Então: No primeiro caso, desenhá-los e não mostrar o botão. No segundo, sem âncora, sem botão e sem “Início da conversa”.
- **C23**. Quando: Ao montar a fixture de equivalência. Então: Incluir um subagente aninhado cujo pai já encerrou. Se só `type` divergir, aceitar e registrar no teste. Parar e perguntar se: Divergir status, contagem, fila, cartão ou título: não ligar o filtro.
- **C24**. Quando: Na medição de saída. Então: Copiar `aut_live_instance.py` de `.agents/.pipeline-history/automations-lote-3.5-2026-12-16-run/` da pasta principal (ignorada pelo git, não aparece num worktree), com sufixo e porta próprios; o banco é escolhido por `SESSIONS_DB`. Parar e perguntar se: O script não garantir as automações desligadas antes do boot: não medir contra o banco real.
- **C25**. Quando: O PR da Fase 2 ficar grande demais para revisar. Então: Entregar T15 e T16 num PR anterior (não dependem do protocolo e já atendem o CA02). O filtro (T12) nunca sai sem T8, T9, T10 e T17.

## Suposições adotadas

- A meta de +500 ms vira +1 s; os limites de 2 s (abertura) e 1 s (voltar de outro módulo) ficam.
- RNF01 reescrito: o tempo não depende do volume de trabalho dos subagentes encerrados, mas cresce com o log do agente principal.
- “Somente os ativos” é literal: concluído, falhou, parado e sem resposta saem da lista e do contador; aguardando aprovação conta como ativo.
- Subagente retomado volta a contar como ativo, com o relógio da execução atual.
- Com o processo parado, chip, detalhe e cartão mostram “parado” para quem ficou sem fim no log.
- O composer fica travado até a conversa carregar pela primeira vez, também sem conexão.
- Cartão resolvido com a mensagem dona fora da janela some (A1, opção A).
- Os casos antigos de retomada continuam como encerrados; o log não é reescrito.
- Sem aparelho disponível, medir celular e tablet com CPU reduzida em 4x no Chrome, registrar como emulação e não bloquear a entrega.
- Vale para a V3 em desktop, tablet e celular.

## Pontos em aberto (não bloqueiam)

- **A1**: Um cartão pendente mostrado no fim, com a mensagem dona fora da janela, some assim que é resolvido. Aceitar? Opções: A) Sim, como no plano de arquitetura; B) Manter a linha “Permitido/Negado” até sair da tela. A: o resultado continua no chip da ferramenta e a decisão feita no cartão já leva o foco ao composer. É a suposição adotada.

## Riscos

- Filtro largo demais esconder uma aprovação. Mitigação: Lista fechada do que se omite (dois tipos, pai encerrado) e teste de equivalência.
- O CLI não anunciar a retomada no mesmo processo. Mitigação: Prova na T1; se não anunciar, registrar a limitação sem bloquear.
- A Fase 1 sair sem a T2: um subagente retomado some da lista. Mitigação: T2 e T4 no mesmo PR.
- Margem curta no CA01 (cerca de 1,1 s medido em protótipo; 2,01 s numa rodada com a máquina ocupada). Mitigação: Medição na T18 e reservas prontas.
- A auditoria das suítes (T13) consumir mais que o próprio lote. Mitigação: Ajudante de teste que envia os eventos seguidos de `replay.complete`.
- Rolagem, foco e leitor de tela não são provados no jsdom. Mitigação: QA no navegador e, se possível, em iPad real.
- Vários subagentes rodando enviam o interior inteiro (mediana 178 KB, máximo 1,1 MB cada). Mitigação: Aceito; medir se aparecer.
- Interior lento sob o `_tx_lock` (baixo: 2 a 72 ms por consulta na maior conversa). Mitigação: Cortar por `seq` a partir do `started`; observar rota acima de 200 ms.
- Ctrl+F não acha o que está fora da janela ou em chip fechado. Mitigação: Aceito.

## Estratégia de testes

- Unitário backend: normalizer (retomada), runtime (semente e aprovação), store (mapa, encerrados, corte no `cutoff`).
- Unitário frontend: reducer (reabertura e junção), janela (âncora, três casos de cartão, FLIP), socket (URL e `last_seq` ausente).
- Integração WS: equivalência (com aprovação pendente, fila, shells, as duas formas de retomada e um `permission.request` de subagente sem pai), queda na abertura, fim do log todo omitido, frames idênticos sem o parâmetro, rota do interior (404, pai desconhecido, `has_more`).
- Tela: contador e lista só de ativos, anúncio, foco; abre no fim, carrega até a primeira mensagem, envio e aprovação em conversa longa, monitor inalterado.
- Só no navegador (QA): posição de rolagem, FLIP, foco, leitor de tela, teclado e toque.
- Medição de saída na tela real com a maior conversa e uma de cerca de 500 eventos.

## Verificação

- cd backend && python -m pytest -q tests/<arquivo>.py  (um arquivo por vez, sem HOOK_LOOPBACK_PORT e sem variáveis CLAUDE*; todos os test_chat_*.py e test_automation_chat_*.py)
- cd frontend && npm test -- --maxWorkers=2
- cd frontend && npm run build -- --outDir <temp>
- CHAT_SDK_CONTRACT=1 python -m pytest -q tests/test_chat_sdk_contract.py  (opt-in, T1, em backend/ com o ambiente limpo)
