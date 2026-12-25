# Card 424: Perguntas e execuções visíveis na face do card do board

A face do card no board V3 passa a destacar perguntas sem resposta e a mostrar o estado da última execução de automação ligada ao card. `GET /api/cards` ganha o resumo dessa execução, por card e sem somar filhos ao pai (os subcards recebem o seu na API, sem tela nesta entrega), sem migração de banco, em um único PR.

Status: refinado em 2026-12-25, perguntas respondidas. Nada implementado nem testado.

## O quê

- Card com pergunta sem resposta se destaca: chip cheio com a contagem e barra lateral.
- Card mostra a run em andamento ("Rodando", "Na fila", "Em espera") ou o resultado da última encerrada.
- Regra da última run: mostra a que está em andamento; sem nenhuma, a que terminou por último.
- Falha, avisos, interrupção, "pede atenção" e "marcada como erro" ficam em destaque; concluída, cancelada (sem essas marcas) e marcada como concluída ficam discretas, assim como toda run encerrada em coluna de concluído.
- O sinal se atualiza sozinho, pelo ciclo de leitura de cards que já existe (cerca de 5 s).
- Cada card mostra somente a própria run: o pai, só as executadas direto nele. A API já entrega a de cada card filho, sem exibi-la nesta entrega.

## Por quê

Olhando o board, sem abrir cada card, o dono precisa saber quais cards esperam resposta e o que está rodando ou terminou. Hoje as perguntas aparecem só como um chip discreto entre os demais, e a execução não aparece no board.

## Onde

- `backend/app/automation/store.py` (alterar): Novo `last_runs_by_card`, dono da regra de escolha da run.
- `backend/app/automation/service.py` (alterar): Novo `last_runs_of_cards`, que monta o formato público.
- `backend/app/models.py` (alterar): Novo `CardLastRun`; `Card` ganha `last_run`.
- `backend/app/main.py` (alterar): `list_cards` junta cards, subcards e runs e tolera falha na leitura das runs.
- `backend/tests/test_automation_last_runs.py` (criar): Testes da regra de escolha no store.
- `backend/tests/test_cards_last_run.py` (criar): Testes do contrato da API.
- `frontend/src/layouts/v3/modules/board/CardSignals.jsx` (criar): Linha de sinais da face, com a regra de destaque e os textos.
- `frontend/src/layouts/v3/modules/board/BoardCardFace.jsx` (alterar): Usa a linha de sinais, a classe de pendência e o resumo acessível.
- `frontend/src/layouts/v3/modules/board/BoardCardFace.test.jsx` (alterar): Ordem dos elementos, texto do resumo e casos novos.
- `frontend/src/layouts/v3/modules/board/Board.css` (alterar): Estilos de pendência, chip cheio, run discreta e pulso.
- `frontend/src/hooks/useCards.test.js` (alterar): Regressão: editar e mover não apagam a run (somente teste).

## Perguntas

### D1 (bloqueante): Depois que uma execução automática de um card termina, até quando o resultado dela deve continuar aparecendo no card do board?

- A) Até a próxima execução do mesmo card. Não exige guardar nada novo. Custo: uma falha que você já resolveu à mão continua em destaque até a próxima execução, porque a tela de Automações não oferece como marcar uma falha comum como resolvida (a exceção são cards em colunas de concluído, onde ela fica discreta).
- B) Some depois que você abrir o card. Exige guardar no servidor, por card, que o resultado já foi visto: mudança no banco de dados e uma entrega maior.
- C) Como A, mas a falha comum fica discreta depois que você a vê na aba "Erros" de Automações. Reaproveita a marca de "já visto" que a tela guarda no próprio aparelho: sem mudança no banco, porém vale por aparelho (o celular e o computador podem mostrar destaques diferentes).

Recomendação: A, porque atende o pedido ("usar sempre a última run") sem estado novo; B ou C podem ser feitas depois.

Resposta: A: o resultado fica no card até a próxima execução do mesmo card.

### D2: Se uma execução falha em um card que já está numa coluna de concluído, o card deve chamar atenção?

- A) Não: o resultado aparece de forma discreta, como já acontece com o prazo atrasado de um card entregue. Vale para qualquer execução encerrada nessa coluna. Execução em andamento e perguntas continuam visíveis como nas outras colunas.
- B) Sim: a falha continua em destaque mesmo no card concluído, com o risco de cards já entregues disputarem atenção com os pendentes.

Recomendação: A.

Resposta: A: em coluna de concluído o resultado fica discreto.

### D3: Subcards não aparecem como card próprio no board. As perguntas e execuções deles devem aparecer no card pai?

- A) Não nesta entrega: o card pai mostra só as próprias perguntas e execuções. Uma pergunta feita em um subcard continua invisível no board.
- B) Sim: o card pai passa a somar os sinais dos subcards. Amplia a entrega e exige definir qual execução vence e como indicar que o sinal veio de um subcard.

Recomendação: A.

Resposta: A: nada de exibir filhos nesta entrega (outra tarefa do dono, sem número localizado). Regra: cada card filho mostra somente a própria run; o pai mostra somente as runs executadas direto nele; run só em filho não aparece no pai.

## Tarefas

- **T1** (M): Criar `AutomationStore.last_runs_by_card(card_ids) -> dict[int, dict]`. A chave é estritamente `automation_runs.card_id`, sem join com `parent_id`, e só voltam os ids pedidos. Regra por card, somando todas as automações: ignorar `skipped`; havendo ativa, vale uma ativa (`running > queued > waiting_retry`; empate: `created_at` e depois `rowid` maiores); sem ativa, `ended_key DESC, created_at DESC, rowid DESC`, com `ended_key = CASE WHEN repeat_count > 0 THEN created_at ELSE ended_at END`, nulo por último. Duas consultas, ativas primeiro (senão a run que encerra entre as leituras some por um ciclo), ambas por `_query`; usar a constante `ACTIVE_RUN_STATUSES`; só as colunas do contrato mais `card_id`, nunca `SELECT *`; `json_each(?)` só na segunda (encerradas), e a primeira lê as ativas com `card_id` e descarta em memória as de ids não pedidos; lista vazia devolve `{}` sem consultar. Testes no store: pai e dois filhos com runs próprias, sem vazamento; 2 consultas com 1 id e com 50 ids, nenhuma com lista vazia. Cobre: CA02, CA03, CA04, CA08, CA09, CA14, CA15.
- **T2** (M, depois de T1): Projeção, modelo e endpoint: `AutomationService.last_runs_of_cards(card_ids) -> dict[int, dict]`; `CardLastRun` com `id: str`, `automation_id: int`, `automation_name: str`, `status: str` (texto livre: status desconhecido não pode virar erro 500), `created_at: float`, `started_at`, `ended_at`, `triage: str | None` ("done" ou "error"), `attention_at: float | None`; `Card.last_run: CardLastRun | None = None`. `GET /api/cards` preenche `last_run` em cada card de topo e em cada subcard aninhado, cada um só com as runs cujo `card_id` é o seu; o pai nunca soma nem herda as dos filhos. `POST` (inclusive `/subcards`), `PATCH` e `move` devolvem `null` ("não consultado") e o cliente não copia. Em `main.py:list_cards`, juntar os ids de topo e de `card["subcards"]`, chamar `last_runs_of_cards` uma única vez e atribuir a cada dict o resultado do próprio id, antes de `Card(**...)`; não colocar em `_hydrate_top_level_rows` (também serve `list_by_cliente`/MCP, inalterados). Em `list_cards`, `except Exception`: responde 200 com `last_run` nulo no topo e nos filhos, loga só o tipo e só na transição de lido para falho; sem `wait_for`. No teste de API, provar uma só chamada de `last_runs_of_cards`, com os ids de topo e de filhos; run ativa de filho é inserida como `running`, com a aplicação já no ar. Cobre: CA10, CA11, CA12, CA14, CA15.
- **T3** (M): Linha de sinais (`CardSignals.jsx`): primeiro filho do card, perguntas antes da run; sem sinal, não existe no DOM. O chip "1 pergunta" / "N perguntas" sai de `__meta`, com "?" em nó `aria-hidden`; `article` ganha `--pending`. Destaque: `isLoud = isActive(run) || (viewOf(run) !== 'done' && card.status !== doneSlug)` (`runStates.js`). Usar o `RunStateChip` sem alteração, com a prop `text`: "Rodando", "Na fila", "Em espera", "Run concluída", "Run concluída com avisos", "Run falhou", "Run interrompida", "Run cancelada", "Estado desconhecido"; Sufixos: "· pede atenção" só quando `hasPendingAttention(run)` (`runStates.js`); "· marcada como erro" quando `triage === "error"`. Valem para `succeeded` e `cancelled` (ex.: "Run concluída · marcada como erro"). Sem abreviar. O chip de perguntas mostra "?" no lugar do ponto de `tone="state"`, e o CSS dele usa seletor mais específico que `.v3-chip--accent-*`. Discreta: classe no elemento em volta. Resumo acessível: "N perguntas sem resposta", run, prioridade, prazo, automação; a linha visual leva `aria-hidden`. `BoardCardFace`/`CardSignals` leem só `card.last_run`, nunca `card.subcards`, sem UI de filho; testar que pai com `last_run: null` e filho `running` não cria a linha de sinais nem texto de run no resumo. `BoardOverlay` não muda. Atualizar os testes (ordem dos elementos, texto exato do resumo, `chipText` mirando a classe do chip de perguntas) e, em `useCards.test.js`, provar que `updateCard` (topo e subcard) e `moveCard` (só topo) com `last_run: null` não apagam a run local (sem código novo no hook). Cobre: CA01, CA02, CA03, CA05, CA06, CA07, CA08, CA10, CA11, CA13, CA14.
- **T4** (P, depois de T3): Estilos: `--pending` só com `box-shadow: inset 4px 0 0 var(--v3-fin)`, sem contorno no card; chip de perguntas cheio (`--v3-fin` / `--v3-fin-on`); "Run interrompida", "Na fila" e "Em espera" em destaque com contorno neutro no chip; a classe discreta (sem fundo nem contorno) no elemento em volta vence os accents; pulso do ponto em `running` só em `opacity`, parado com `prefers-reduced-motion`; só tokens `--v3-*`; sem `transform`, `filter`, `will-change` ou `contain`. Cobre: CA01, CA05, CA10, CA13.
- **T5** (P, depois de T2 e T4): Conferência visual: coluna de 10 cards, 6 com pergunta; temas claro e escuro, fonte IBM Plex, celular; "12 perguntas + Run concluída com avisos" com título longo quebra linha sem rolagem horizontal; card urgente ou bug sem pergunta não parece pendente. Backend de teste com `SESSIONS_DB` vazio e sem runs ativas (linha inserida à mão pode ser executada pelo runner ou reconciliada no boot); estados simulados interceptando a resposta de `GET /api/cards` no navegador (Playwright). O proxy do Vite aponta para a porta 8000: usar `API_PORT=8010` (ver README). Cobre: CA01, CA05, CA06, CA13.

## Critérios de aceitação

- **CA01**: Numa coluna em que a maioria dos cards tem pergunta, o card pendente se reconhece (chip cheio e barra lateral, sem contorno) e o sinal da run continua visível; respondida a última, o realce some em um ciclo.
- **CA02**: `running` mostra "Rodando", `queued` mostra "Na fila", `waiting_retry` mostra "Em espera".
- **CA03**: Runs encerradas mostram "Run concluída", "Run concluída com avisos", "Run falhou", "Run interrompida" ou "Run cancelada".
- **CA04**: Uma run nova substitui o resultado anterior.
- **CA05**: Run encerrada e perguntas aparecem juntas, legíveis sem depender de cor.
- **CA06**: "Rodando" vira o resultado em cerca de 5 s, sem recarregar.
- **CA07**: Editar ou mover o card não apaga nem pisca o sinal.
- **CA08**: Sem run, ou só com `skipped`, e sem pergunta, o card fica como hoje (a linha de sinais não existe no DOM).
- **CA09**: Entre ativas, `running > queued > waiting_retry`; a run exibida como ativa, ao encerrar sem outra ativa, mostra o próprio resultado.
- **CA10**: Run marcada como concluída perde o destaque; marcada como erro mantém e, se era `succeeded` ou `cancelled`, mostra "· marcada como erro", nunca "· pede atenção".
- **CA11**: `succeeded` com "Me avisar" pendente mostra "· pede atenção"; depois de marcada como vista, vale a situação para onde a run volta (uma falha segue em destaque).
- **CA12**: Falha ao ler as runs não derruba o board nem esconde as perguntas; `last_run` fica `null` no topo e nos filhos.
- **CA13**: Em coluna de concluído, a run encerrada é discreta; "Rodando" e perguntas seguem visíveis.
- **CA14**: O pai mostra só a própria run; se só os filhos têm run, `last_run` do pai é `null` e a face não mostra run.
- **CA15**: Cada filho recebe só a própria run na API, mesmo com pai ou irmão com run mais nova ou ativa; sem run, `null`.

## Decisões pré-autorizadas

- **C1**: se `ended_at` vier nulo em run encerrada. Então: Ordenar por último, sem inventar data. Parar e reportar: Houver mais de uma por card no banco real.
- **C2**: se o status da run for desconhecido. Então: Mostrar "Estado desconhecido", discreto (`viewOf` já devolve `done`).
- **C3**: se os chips não couberem na largura útil do card (cerca de 214px). Então: Quebrar para a segunda linha; nunca abreviar nem cortar. Parar e reportar: Houver rolagem horizontal no card.
- **C4**: se o teste de ordem ou de resumo quebrar pela nova posição. Então: Atualizar o esperado. Parar e reportar: Quebrar teste fora de `modules/board` ou `useCards`.
- **C5**: se `GET /api/cards` ficar mais de 50 ms mais lento com o banco real. Então: Criar índice em migração posterior às colunas da fase 2 e à migração da tarefa 431 (se já tiver entrado), nunca em `_SCHEMA`. Parar e reportar: Sempre, antes de criar o índice: a mudança de schema precisa de aprovação.
- **C6**: se `main` avançar em `BoardCardFace.jsx`, `Board.css`, `store.py`, `service.py` ou `main.py`. Então: Fazer rebase antes da tarefa que toca o arquivo.
- **C7**: se o modal aberto mostrar "Rodando" depois de a face já mostrar o resultado. Então: Aceitar: `CardRuns.jsx` lê só ao abrir, comportamento de hoje. Não acrescentar poll.
- **C8**: se um dos PRs #83 (431), #87 (433) ou #88 (434) entrar na `main` antes desta entrega. Então: Fazer rebase e manter os métodos junto de `last_runs` (`store.py`), de `card_runs` (`service.py`) e em `list_cards` (`main.py`). Parar e reportar: `list_cards` ou `_query` tiver mudado.

## Fora de escopo

- Board V2 (`BoardV2.jsx` não muda).
- Sinal de execução para chats manuais ou sessões de terminal.
- Perguntas e runs de subcards no card pai (decisão do dono, D3).
- Novas notificações push.
- Ações na face do card (cancelar, triar, abrir o chat da run) e responder pergunta pela face.
- Mudanças na tela de Automações e nas regras de triagem.
- Ferramentas MCP (`listar_cards` não ganha o campo).
- Filtro, contador ou tempo decorrido por run ou pergunta.
- Exibir cards filhos no board (outra tarefa do dono, sem número localizado).

## Riscos

- A leitura do board divide a trava do `automation_store` com o executor de automações (pior caso perto de 5 s de `busy_timeout`). Mitigação: Consultas curtas, só com as colunas do resumo.
- Sem índice novo, a leitura pode ficar lenta com muito histórico de runs. Mitigação: Reavaliar conforme a contingência C5.
- Falha comum não tem triagem em Automações: fica em destaque até a próxima run, salvo em coluna de concluído. Mitigação: Aceito pelo dono (D1, opção A).
- Na primeira subida, o preenchimento retroativo da triagem de runs antigas pode deixar uma falha antiga em destaque. Mitigação: É o comportamento esperado.
- Uma falha some da face se outra run paralela do mesmo card encerrar depois com sucesso; o mesmo vale para um aviso "Me avisar" de run antiga. Mitigação: Ambos continuam visíveis em Automações.
- Na recusa de agendamento agrupada, a triagem da linha compartilhada é zerada por outro card, e o segundo card não ganha linha própria. Mitigação: Limite já existente, fora de escopo.
- Um agente mexendo no card por chat comum não gera "Rodando": o card parece parado. Mitigação: Limitação registrada, sem mitigação nesta entrega.
- Perguntas e runs de subcards não sobem ao card pai e, até a outra tarefa do dono, não aparecem no board; pai sem run própria fica sem sinal de run. Mitigação: Decisão do dono (D3); a API já entrega o `last_run` de cada filho.
- A lista de runs no modal do card pode divergir da face (só lê ao abrir e ordena por criação). Mitigação: Aceito; ver contingência C7.
- A lista de avisos em desenvolvimento no card 427 usa a marca local de falhas vistas: uma falha já vista sai dos avisos e continua em destaque no board. Mitigação: Aceito: o dono escolheu a opção A na D1, sem usar a marca local.

## Suposições

- O resultado da run encerrada fica no card até a próxima run (D1, opção A).
- UI só na V3 e só na face dos cards de topo; a API já entrega `last_run` dos subcards.
- "Run" é uma execução de automação ligada ao card.
- Em coluna de concluído, toda run encerrada fica discreta (falha, avisos, interrompida e "Me avisar"), não só a falha (D2).
- Perguntas e runs de subcards não sobem ao card pai (decisão do dono, D3).
- Várias runs ativas mostram uma só, sem contador.
- Contorno neutro (peso médio) para "Run interrompida", "Na fila" e "Em espera" em destaque.
- "Run executada direto no card pai" é a run com `card_id` igual ao do pai, qualquer que seja o gatilho.

## Testes

- Store: run ativa antiga contra concluída mais nova; `ended_at` invertido em relação a `created_at`; pares entre `running`, `queued` e `waiting_retry`; `repeat_count > 0`; `skipped` sozinha e sobre sucesso; `ended_at` nulo; empates; dois cards sem vazamento; pai e filhos sem vazamento, inclusive com run do filho `running`, `queued` ou `waiting_retry`; 2 consultas com 1 e com 50 ids; lista vazia sem consulta.
- API, sempre sobre o corpo HTTP (o `response_model` descarta campo não declarado): todos os campos, inclusive `triage` e `attention_at`, com `last_run` preenchido no caminho bom; store falhando responde 200 com `last_run` nulo e perguntas presentes; subcard com a própria run e `POST /subcards` devolvendo `null`; run só no filho, só no pai e em ambos (a do filho mais nova ou ativa); dois filhos do mesmo pai sem mistura, e filho sem run `null`; `last_runs_of_cards` chamado uma vez por `GET`, com os ids de topo e de filhos (sem contar consultas com a aplicação no ar, por causa do runner e do agendador); sem `failure_detail` na resposta. Reusar a fixture `client` e o `insert_run` de `test_cards_automation_runs_endpoint.py`.
- Hook: só a regressão de editar (topo e subcard) e mover (topo).
- Componente: destaque e texto (status, triagem, atenção, coluna de concluído e status desconhecido); face sem sinal igual a hoje; combinações; resumo acessível; nenhum controle novo na linha.
- Mocks: só `api` no frontend e a falha do store na API; SQLite real em arquivo temporário.
- Lint, typecheck e CI: nenhum disponível no projeto.
- Comandos do backend: com o ambiente virtual do backend ativo. Os arquivos `test_automation_last_runs.py` e `test_cards_last_run.py` são novos; `npm ci` é necessário em cópia de trabalho sem `node_modules`.
- Componente: `succeeded` e `cancelled` marcadas como erro mostram "· marcada como erro", sem "· pede atenção".

## Verificação

```bash
cd backend && python -m pytest tests/test_automation_last_runs.py tests/test_cards_last_run.py tests/test_cards_endpoints.py tests/test_cards_automation_runs_endpoint.py -q
cd backend && python -m pytest -q
cd frontend && npm ci
cd frontend && npm test
cd frontend && npm run build
```
