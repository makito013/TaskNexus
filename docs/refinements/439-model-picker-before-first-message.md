# Card 439: Escolher o modelo antes da primeira mensagem

O diálogo "Novo chat" ganha um campo "Modelo" (padrão do agente, catálogo ou texto livre) e o chat recém-aberto passa a mostrar o chip e o item "Trocar modelo…" antes da primeira mensagem, com a troca valendo já no primeiro turno. Um PR só, sem tabela, rota ou evento novo.

Status: refinado em 2026-12-27. Nenhuma dúvida bloqueante; as três escolhas em "Perguntas" foram adotadas por recomendação, sem resposta do dono. Nada implementado nem testado.

## O quê

- Campo "Modelo" no diálogo "Novo chat" (pelo Chat e por Projetos), só para agentes Claude: "Padrão do agente" (pré-selecionado), entradas habilitadas do catálogo e "Outro…" para digitar.
- Modelo digitado válido e fora do catálogo vale para o chat criado e não é gravado no catálogo.
- Chat sem modelo definido mostra o chip "Padrão do agente" e o item "Trocar modelo…" antes da primeira mensagem.
- Troca feita enquanto o processo sobe vale no processo; o cartão só confirma o valor pedido e "Aplicando…" sempre termina.
- Depois de falha na subida, dá para trocar o modelo e "Tentar de novo" libera o chat.

## Por quê e causa raiz

O chat nasce no modelo padrão do agente, que o usuário não vê nem escolhe antes da primeira mensagem, e só consegue trocar depois de gastar o primeiro turno.

- `frontend/src/layouts/v3/modules/chat/NewChatDialog.jsx:126`: a sessão é criada sem `model`, embora a API já aceite.
- `frontend/src/layouts/v3/modules/chat/ChatHeader.jsx:147` e `:204`: menu e chip dependem de `model`, nulo até o primeiro turno.
- `backend/app/chat/service.py:701-709`: `set_model` não usa `session_lock` (`set_permission_mode`, logo abaixo, usa); exposta cedo, a troca pode não chegar ao processo que está subindo.
- `frontend/src/layouts/v3/modules/chat/cards/ModelCard.jsx:67`: qualquer mudança de modelo conta como confirmação.
- `frontend/src/utils/chatEvents.js:414-418`: o aviso de falha de subida só sai com eventos que dependem de um turno, e o campo de mensagem está bloqueado.

## Decisões

- Só a criação aceita modelo fora do catálogo; `set_model` e Automações continuam restritos.
- O modelo digitado não entra no catálogo, nem pela lista que o CLI devolve.
- O cartão confirma pelo valor exato pedido, com limite de 35 s.
- Trocar de modelo continua possível em `spawn_failed` e `resume_failed`; bloqueado só em `engine_unavailable`.
- A sintaxe é validada no servidor; o cliente só apara e recusa vazio.

## Onde

- `backend/app/chat/service.py` (alterar): Portão próprio da criação e `session_lock` em `set_model`.
- `backend/app/chat/store.py` (alterar): `get_model_enabled` distingue entrada ausente de desativada.
- `backend/app/chat/runtime.py` (alterar): `_cmd_init_info` não deixa o modelo digitado voltar ao catálogo.
- `frontend/src/layouts/v3/modules/chat/NewChatDialog.jsx` (alterar): Campo "Modelo", "Outro…" e erros específicos.
- `frontend/src/layouts/v3/modules/chat/ChatHeader.jsx` (alterar): Chip e item de menu também com modelo nulo.
- `frontend/src/layouts/v3/modules/chat/ChatScreen.jsx` (alterar): Quando oferecer e quando bloquear o seletor.
- `frontend/src/layouts/v3/modules/chat/ChatScreen.css` (alterar): Largura máxima e reticências do chip.
- `frontend/src/layouts/v3/modules/chat/cards/ModelCard.jsx` (alterar): Confirmação pelo valor pedido, tempo-limite, linha "Atual".
- `frontend/src/layouts/v3/modules/chat/useChatSession.js` (alterar): Fechar o aviso de falha quando a reabertura responde `idle` (C1).
- `backend/tests/test_chat_endpoints.py` (alterar): Portão, corrida e um caso que muda de código de erro.
- `frontend/src/layouts/v3/modules/chat/cards/cards.test.jsx` (alterar): Confirmação nova e ajuste de um caso existente.
- `frontend/src/layouts/v3/modules/chat/NewChatDialog.test.jsx` (alterar): Simular `fetchModels` (idem nos demais testes do diálogo, se preciso).
- `frontend/src/layouts/v3/modules/chat/NewChatDialog.model.test.jsx` (criar): Testes do campo "Modelo".
- `frontend/src/layouts/v3/modules/chat/ChatScreen.modelPicker.test.jsx` (criar): Testes do cabeçalho e da tela.

`StatusBanner.jsx` só muda se C4 disparar. Sem mudança em `chatApi.js`, `api.py`, Automações ou esquema do banco.

## Perguntas

Adotadas por recomendação, sem resposta do dono. Não bloqueiam.

### D1: Como o modelo digitado à mão é aceito?

- A) O backend aceita qualquer valor com sintaxe válida, inclusive desativado.
- B) O frontend grava no catálogo e depois cria o chat.
- C) Só na criação: habilitado passa, desativado é recusado, ausente com sintaxe válida passa sem ser gravado.

Recomendação: C (adotada sem resposta do dono): atende o card sem sujar o catálogo nem mudar as Automações.

### A1: O diálogo deve lembrar o último modelo escolhido?

- A) Não: sempre começa em "Padrão do agente".
- B) Sim, por agente, neste navegador, com o valor visível no campo.

Recomendação: A (adotada sem resposta do dono): previsível. Custo: quem quer sempre outro modelo escolhe a cada chat novo.

### A2: O cartão "Modelo desta conversa" também deve aceitar texto livre?

- A) Não nesta entrega.
- B) Sim, o que exige afrouxar `set_model`.

Recomendação: A (adotada sem resposta do dono): o card pede a escrita no diálogo. Custo: após trocar, não dá para voltar ao modelo digitado.

## Tarefas (em ordem)

- **T0** (P): Sondagem no CLI real (script descartável fora do repo, `claude_agent_sdk` do venv, `cli_path` e ambiente do agente usado pelo app): modelo `haiku`, id inexistente (chat novo e retomada) e id completo válido fora do catálogo. Anotar versão do CLI, se o inexistente falha no `connect` ou no turno, se `set_model` é aceito antes da primeira query e a grafia devolvida por `get_server_info()`; os dois últimos não exigem turno. Grafia diferente ou sondagem impossível: aplicar C7.
- **T1** (P): Portão da criação: `ChatStore.get_model_enabled(value) -> bool | None`. Em `create`, antes de qualquer gravação: sintaxe inválida (inclusive `""`) → `invalid_model`; desativado → `model_not_allowed`; habilitado ou ausente passa, sem gravar no catálogo. `set_model` e Automações continuam em `_require_model_in_catalog`; comentar por que há duas regras. Cobre CA04, CA05.
- **T2** (P): `set_model` sob `session_lock`, como `set_permission_mode`: sem runtime grava a linha e publica `model.changed` sob a trava; com runtime, sai da trava e envia o comando. No teste de chat novo, prender a subida antes de criar (C6). Cobre CA07.
- **T3** (P, depois de T0): Em `_cmd_init_info`, descartar da lista do CLI o valor igual a `spec.model`. Alternativa pré-autorizada em C7. Cobre CA04.
- **T4** (M): `ModelCard`: sucesso só quando `currentModel` for igual ao valor pedido; erro em `command.rejected` do pedido ou após 35 s (`cancelRequest`); confirmação tardia vira sucesso (C3). Selo "atual": igualdade exata tem prioridade sobre a regra por trecho e só ela ignora o clique. Linha "Atual:" conforme C2. Na frase de erro, manter a regra atual e trocar "o mesmo" por "Padrão do agente". Cobre CA06, CA07, CA10.
- **T5** (M, depois de T2 e T4): Cabeçalho e tela: chip e item dependem de `onOpenModel` (sem modelo, "Padrão do agente", também no `aria-label`); `onOpenModel` só com modelo conhecido ou `state.replayComplete`; terminal sem os dois. Para o modelo, bloquear só em `engine_unavailable`. Sem conexão aberta, recusar a troca na hora. Chip com `max-width: 220px`, reticências e `title`. Aplicar C1 (obrigatória). Cobre CA06, CA10.
- **T6** (M, depois de T1 e T3): Diálogo: campo após "Agente", oculto para agente de terminal; `fetchModels()` na montagem (só habilitadas, sem `default`; resposta que não é lista conta como falha); nomes repetidos viram `Nome (value)`; "Outro…" com sentinela `__custom__`. Padrão não envia `model`; texto é aparado. "Outro…" vazio com agente Claude: erro no campo e sair antes de `setSubmitting(true)`. `invalid_model` e `model_not_allowed` no campo de origem, resto no rodapé, sempre liberando o botão; nada é limpo. Sem `data-autofocus`; a regex não é copiada no cliente. Cobre CA01–CA05, CA08, CA09.
- **T7** (M, depois de T5 e T6): Suítes, build, QA com CLI real e, na entrega, atualizar o cartão de dívida `20261201-v3-chat-model-switch-race` (trava resolvida; tempo-limite do servidor segue aberto). Cobre CA01–CA10.

## Critérios de aceitação

- **CA01**: "Novo chat" com agente Claude, pelo Chat e por Projetos, mostra o campo "Modelo" rotulado e utilizável por teclado, sem mudar o foco inicial. Com agente de terminal o campo some e nada de modelo é enviado.
- **CA02**: Sem mexer no campo, o `POST /api/chat/sessions` não leva `model`. A lista não tem `default`; nomes repetidos mostram o `value`.
- **CA03**: Escolhendo Haiku, o corpo leva `model: "haiku"`, o chip mostra o modelo antes da primeira mensagem e o primeiro turno roda em Haiku.
- **CA04**: Um id válido fora do catálogo cria o chat com ele e o catálogo não ganha esse id. Automações continuam restritas às entradas habilitadas.
- **CA05**: Sintaxe inválida ou "Outro…" vazio não cria o chat, mostra o erro no campo e nunca cai no padrão em silêncio.
- **CA06**: Chat novo sem modelo: abaixo de 1280px o menu "Mais ações" tem "Trocar modelo…"; em tela larga o chip está visível; a troca vale no primeiro turno. Terminal sem chip nem item.
- **CA07**: Com o motor falso segurando a subida, a troca vale no processo criado, nos caminhos de envio e de abertura, inclusive se a subida falhar depois. O `init` do padrão não conta como confirmação.
- **CA08**: Com `model_not_allowed`, o diálogo diz que o modelo não está liberado, continua aberto e preserva o preenchido.
- **CA09**: Com `GET /api/chat/models` falhando, o chat ainda é criado no padrão.
- **CA10**: Modelo com sintaxe válida mas inexistente gera erro visível e permite trocar em seguida. Após `spawn_failed`, trocar o modelo e tocar em "Tentar de novo" remove o aviso e libera o campo de mensagem.

## Testes e QA

- Backend com `FakeEngine` (CLI, SDK e rede simulados): criação ausente, vazia, inválida, habilitada, desativada e fora do catálogo, sem sessão gravada nos 422; catálogo intacto quando `server_info` devolve o modelo digitado; corrida por `send` e `open`, chat novo, retomada e subida que falha.
- `test_create_refusals`, caso `--mcp-config=evil`, passa a esperar `invalid_model`.
- Frontend com API e socket simulados: cartão (confirmação, recusa, tempo-limite e tardia), cabeçalho antes e depois do replay, aviso de falha, diálogo (todos os estados de erro e catálogo falhando). Ajustar "choosing the current model does nothing" para `currentModel="haiku"`.
- QA com CLI real em instância paralela (portas e `HOOK_LOOPBACK_PORT` livres, `SESSIONS_DB` em cópia, `FRONTEND_DIST` do worktree), nunca em produção; projeto sandbox; até 12 turnos, contando T0.
- Q1 padrão sem `model` (CA01, CA02); Q2 Haiku (CA03); Q3 id fora do catálogo, que não pode aparecer em `chat_models`, bloqueia a entrega (CA04); Q4 inválido e vazio (CA05); Q5 desativado (CA08).
- Q6 trocar logo ao abrir e enviar (CA06, CA07); Q7 inexistente em chat novo (CA10); Q8 inexistente, fechar e retomar (CA10); Q9 catálogo bloqueado (CA09); Q10 larguras 1440, 1000 e 390, teclado e agente de terminal (CA01, CA06).
- Sem lint, typecheck ou CI no projeto.

```bash
# backend com o ambiente virtual ativo
cd backend && env -u HOOK_LOOPBACK_PORT python -m pytest -q
cd frontend && npm ci
cd frontend && npm test
cd frontend && npm run build
```

## Decisões pré-autorizadas

- **C1**: se (Fazer sempre, na T5) com o aviso `spawn_failed`, `openSession` responder `{status: "idle"}`. Então: Em `useChatSession.open`, despachar `local.banner_dismissed` para `spawn_failed` e `resume_failed`. Limite aceito: recarregar antes da primeira mensagem reexibe o aviso. Parar e reportar: For preciso criar evento novo no servidor.
- **C2**: se O modelo atual não for igual ao `value` de nenhuma entrada. Então: A linha "Atual" mostra o valor bruto; `isCurrentModel` continua igual e a prioridade da igualdade exata fica no componente.
- **C3**: se `currentModel` ficar igual ao pedido depois de erro por tempo ou `process_error` do mesmo pedido. Então: Virar sucesso. Não vale para `model_not_allowed` nem erro sem `requestId`.
- **C4**: se T0 ou Q8 mostrar `resume_failed` para modelo inexistente na retomada. Então: Acrescentar a ação `retry` ao aviso `resume_failed` em `StatusBanner.jsx` e aplicar C1. Parar e reportar: A retomada falhar também com modelo válido.
- **C5**: se "Outro…" vazio com agente Claude, ou erro do servidor. Então: Validar antes de `setSubmitting(true)`; em erro do servidor, voltar `submitting` a falso.
- **C6**: se O teste de corrida for de chat novo. Então: Prender a subida antes de criar (`engine.gate` ou `_slow_spawn`); o helper existente serve à retomada.
- **C7**: se T0 devolver o id com outra grafia, ou não puder rodar. Então: Não semear o catálogo a partir de processo cujo `spec.model` está ausente dele; campo novo em `InitInfo` com padrão `None`. Parar e reportar: O id digitado ainda aparecer em `chat_models` (Q3).
- **C8**: se Protótipo ou design divergirem do plano técnico. Então: Vale o plano técnico: sem "Tentar de novo" e "Carregando modelos…" no campo, sem textos novos no cartão, 35 s (não 15 s), troca liberada em `resume_failed`. Catálogo em falha: só a ajuda "Não foi possível carregar os modelos. Você ainda pode usar o padrão ou escrever um."
- **C9**: se `fetchModels` devolver algo que não é lista. Então: Tratar como catálogo em falha.
- **C10**: se O teto de 12 turnos apertar. Então: Cortar Q5 e Q9 do CLI real (têm teste automatizado) e enviar mensagem em só um chat de Q1; manter Q3, Q6, Q7 e Q8. Parar e reportar: Atingir o teto.

## Fora de escopo

- Gravar o modelo digitado no catálogo; tela de gestão, limpeza ou catálogo por agente.
- Texto livre no cartão do chat; lembrar a última escolha.
- V2, visão de terminal, editor de Automações e modelo na passagem de chat para terminal.
- Configurações dos agentes.
- Tempo-limite de servidor da dívida de troca de modelo.
- Botão "Tentar de novo" e "Carregando modelos…" no campo; textos novos no cartão; endpoint REST de troca.

## Riscos

- O CLI devolver o modelo digitado com outra grafia e sujar o catálogo. Mitigação: T0, C7 e Q3.
- Momento da falha de modelo inexistente não verificado. Mitigação: Desenho cobre subida e turno; Q7 e Q8 confirmam.
- Subida pode levar até 60 s e o cartão desiste em 35 s. Mitigação: C3.
- Interface nova com backend antigo recusa o modelo digitado. Mitigação: Publicar os dois juntos e reiniciar o backend.
- Catálogo global: modelo de gateway pode falhar em outro agente. Mitigação: Mesma recuperação do modelo inexistente.
- Maiúsculas não são normalizadas ("Opus" é tratado como fora do catálogo). Mitigação: Enviar como digitado; recuperação da CA10.
- PR #87 (aberto) e o card 438 tocam arquivos da tela do chat. Mitigação: Repetir a comparação antes do PR da implementação.
- `send` logo após `set_model` durante a subida poderia tomar a trava antes. Mitigação: Se o teste mostrar ordem instável, mover a checagem de catálogo sem alterar o contrato.

## Suposições adotadas

- Modelo digitado é aceito só na criação e não é salvo no catálogo (adotado sem resposta do dono).
- A última escolha não é lembrada (adotado sem resposta do dono).
- Não há texto livre no cartão de modelo do chat (adotado sem resposta do dono).
- "Desativado" é preferência, não barreira de segurança. Ids com `/` ou acima de 64 caracteres continuam recusados.
- Sintaxe inválida na criação responde `invalid_model`; no WebSocket, `set_model` segue com `model_not_allowed`.
- O `init` do CLI só chega com a primeira mensagem (T0 confirma).

## PR #87

O PR #87 está aberto. `ChatHeader.jsx` e `ChatScreen.jsx` foram comparados e não há mudança própria dele a reconciliar; em `ChatScreen.css`, ele não altera as regras do chip nem do cartão de modelo. Este card não espera o #87. Repetir a comparação antes de abrir o PR da implementação.
