# Card 443: Agendamento retoma o mesmo chat e espera o limite de uso

Nas automações do Claude, a nova tentativa passa a continuar na mesma conversa, e o limite de uso vira uma espera que não gasta tentativa e segue sozinha. Ordem de entrega: entrada do card 441, correção do travamento do banco de conversas (não depende de nenhuma resposta), ajuste no vigia de continuidade e, por último, a retomada.

Status: refinamento com pendências em 2026-12-30. Quatro perguntas aguardam o dono (Q1 a Q4). Nada implementado; nenhum teste executado contra o CLI.

## O quê

- A nova tentativa de uma execução do Claude continua na mesma conversa, e `Abrir chat` mostra tudo no mesmo histórico.
- No limite de uso com horário de retorno informado, a execução fica em `Em espera` e continua sozinha depois desse horário, mesmo com 0 tentativas extras e sem gastar tentativa.
- Quando não der para retomar, a execução segue em um chat novo com o comando original e registra um aviso.
- A retomada roda com as mesmas permissões e restrições da execução original.
- O vigia de continuidade deixa de retomar os chats de automação, para os dois não agirem na mesma conversa (depende da Q2).
- Os textos da lista de execuções, do monitor, dos anúncios e do editor passam a descrever o comportamento real.
- Correção separada do travamento `database is locked` no banco de conversas.

## Por quê

Hoje cada nova tentativa abre uma conversa do zero e reenvia o comando: o agente refaz o que já tinha feito, gasta mais e perde o contexto. O limite de uso ainda gasta tentativas e pode encerrar a execução como falha. O ganho principal é não refazer trabalho nem repetir efeitos. A economia de tokens existe, mas não é custo zero: o histórico é reprocessado, e a medição indica cerca de um terço na mediana (em corte muito no começo, retomar pode custar mais que recomeçar).

## Perguntas pendentes

### Q1

A mudança vale só para quando a automação tenta de novo (erro ou limite de uso), ou cada novo disparo do agendamento também deve continuar o chat do disparo anterior? O título do card permite as duas leituras; a descrição fala só de erro e de limite. Enquanto não houver resposta, assume-se só nova tentativa e limite.

- A) Só nova tentativa e limite de uso (recomendada): cada disparo novo continua abrindo um chat novo; o que já está planejado neste documento não muda.
- B) Também entre disparos: um mesmo chat acumula todas as execuções do agendamento, cresce sem parar e encarece cada uma. Precisa de novo planejamento.

Recomendação: A. É o que a descrição pede e evita um chat que só cresce.

### Q2

O seu vigia de continuidade (uma tarefa agendada do Windows que a cada 15 minutos retoma sessões do Claude paradas por limite ou erro) JÁ retoma essas conversas de automação hoje. Ele faz isso fora do TaskNexus, com `acceptEdits` (aceita edições de arquivos sozinho), sem respeitar a lista de ferramentas permitidas da automação, e o trabalho não aparece na tela. Quando o TaskNexus passar a retomar, os dois poderiam escrever na mesma conversa ao mesmo tempo. O TaskNexus deve assumir essas retomadas? Aprovar a opção A autoriza também: a mudança no repositório Ia-Agents, a cópia do `queue.js` para os 4 perfis do Claude e uma limpeza única da fila do vigia (com a tarefa agendada desligada durante a limpeza). Enquanto não houver resposta, assume-se A no planejamento, mas nada é ativado nem alterado fora deste projeto.

- A) O TaskNexus assume e o vigia ignora chats de automação (recomendada). Autoriza a mudança no Ia-Agents, a cópia nos 4 perfis e a limpeza única da fila. Custo: o vigia deixa de retomar também limite no passo `Ao finalizar`, erro do servidor com tentativas esgotadas, chat de automação que você continuar à mão depois do fim e sessões do Claude abertas pelo agente dentro da automação.
- B) Deixar o vigia como está: a retomada no mesmo chat pelo TaskNexus não é ativada. Entra só a correção do travamento do banco de conversas, e o vigia continua retomando fora dos limites da automação.

Recomendação: A. Encerra o trabalho em dobro e mantém a retomada dentro das permissões da automação. Se preferir executar você mesmo os passos na máquina, diga na resposta.

### Q3

Enquanto a automação espera o limite voltar (ou a próxima tentativa), o que acontece se você escrever naquele chat? Hoje dá para escrever. Enquanto não houver resposta, assume-se que você continua podendo escrever e a automação retoma o mesmo chat.

- A) Pode escrever e a automação retoma o mesmo chat (recomendada): ela envia um pedido para conferir o que já foi feito, incluindo o que você escreveu. Se o chat estiver respondendo na hora, ela espera. Se você resetar ou limpar o chat, ela abre um novo.
- B) Pode escrever, mas aí a automação segue em um chat novo: nada do que você escreveu entra na execução, porém o contexto anterior se perde.
- C) Bloquear o chat durante a espera: você só lê, e para escrever precisa cancelar a execução. A espera pode durar dias e exige tela e regras novas.

Recomendação: A. Mantém o contexto, que é o motivo do card. Risco que sobra: em automação com `Aprovar tudo`, o que você colar ou o agente ler na internet durante a espera passa a fazer parte do contexto de uma execução sem supervisão que pode usar qualquer ferramenta.

### Q4

Por quanto tempo a automação pode ficar esperando o limite de uso voltar antes de desistir? Durante a espera, como hoje, os novos disparos são pulados ou descartados: em automação sem card, todos os da automação; em automação com card, só os do mesmo card (os outros cards continuam rodando). Isso pode durar dias. A maior espera já registrada foi de 24,4 horas. Enquanto não houver resposta, assume-se 8 dias contados do primeiro limite.

- A) 8 dias (recomendada): cobre um limite semanal que venha depois de um limite de 5 horas; os disparos afetados ficam parados durante toda a espera.
- B) 24 horas e depois falha com aviso: libera os próximos disparos mais cedo, mas encerra esperas legítimas (a de 24,4 horas teria falhado).

Recomendação: A. Desistir cedo devolve o problema que o card quer resolver; dá para cancelar a execução quando quiser.

## Suposições adotadas enquanto não há resposta

- Q1 sem resposta: só nova tentativa e limite reaproveitam o chat; um novo disparo abre chat novo.
- Q2 sem resposta: o TaskNexus passa a ser o dono da retomada dos chats de automação, mas nada fora do projeto é alterado sem autorização.
- Q3 sem resposta: a pessoa pode escrever durante a espera; a automação retoma o mesmo chat e, se houver resposta em andamento, aguarda.
- Q4 sem resposta: prazo de 8 dias desde o primeiro limite; novos disparos seguem a regra atual de pular ou descartar.
- Esperar o limite não gasta tentativa, funciona com 0 tentativas extras e não aparece como erro.
- Só o motor Claude (todas as automações e execuções no banco são dele).
- Só recusa de limite com horário de retorno vira espera sem gasto; 429 sem horário é tentativa comum.
- A marca de automação segue a origem do chat, não a política ativa.
- Um `--resume` comum mantém o mesmo id de sessão (ainda não comprovado no TaskNexus).

## Onde

- `backend/app/conversation_store.py` (alterar): Trava em leituras e escritas e desfaz a transação em caso de erro.
- `backend/tests/test_conversation_store_locking.py` (criar): Teste que reproduz o travamento.
- `backend/tests/test_conversation_store_engine.py` (alterar): Um teste protege a regra antiga de nunca desfazer a transação.
- `backend/app/automation/retry_policy.py` (alterar): Regras da espera por limite, tentativas gastas e chat a retomar.
- `backend/app/automation/errors.py` (alterar): Novos códigos `limit_wait_expired` e `conversation_restarted`.
- `backend/app/automation/runner.py` (alterar): Espera, adiamento com chat ocupado, fechamento da tentativa e reinício.
- `backend/app/automation/service.py` (alterar): Campos novos da execução entregues às telas.
- `backend/app/automation/executors/base.py` (alterar): A tentativa passa a levar a chave do chat a retomar.
- `backend/app/automation/executors/chat.py` (alterar): Retomada, recusa da conversa e detecção de chat ocupado.
- `backend/app/chat/service.py` (alterar): Novo `resume_unattended`, marca no processo do CLI e recusa de mensagem da pessoa durante a execução.
- `backend/app/chat/runtime.py` (alterar): Informar se houve trabalho no turno e não encerrar cedo demais.
- `backend/app/main.py` (alterar): Remover a marca de automação do ambiente na subida.
- `backend/tests/test_automation_resume_chat.py` (criar): Testes de integração da retomada com motores falsos.
- `backend/tests/test_automation_retry_policy.py` (alterar): Casos das regras novas.
- `backend/tests/test_automation_runner_retry.py` (alterar): Testes que hoje esperam chat novo a cada tentativa.
- `frontend/src/layouts/v3/modules/automations/RunRow.jsx` (alterar): Textos da espera, tentativas gastas e `Abrir chat`.
- `frontend/src/layouts/v3/modules/automations/runReasons.js` (alterar): Motivo do prazo esgotado e aviso de chat novo.
- `frontend/src/layouts/v3/modules/automations/RetryField.jsx` (alterar): Explicação do comportamento no editor.
- `frontend/src/layouts/v3/modules/automations/useRunAnnouncer.js` (alterar): Anúncio da espera por limite.
- `frontend/src/layouts/v3/modules/monitor/WaitingBlock.jsx` (alterar): Textos da espera no monitor.
- `frontend/src/layouts/v3/modules/monitor/activityModel.js` (alterar): Campos novos no detalhe da execução.
- `frontend/src/layouts/v3/modules/automations/runViewCases.json` (alterar): Ganha casos novos.
- `frontend/src/layouts/v3/modules/automations/RetryField.test.jsx` (alterar): Textos mudam de sentido.
- `frontend/src/layouts/v3/modules/automations/RunRow.test.jsx` (alterar): Textos mudam de sentido.
- `frontend/src/layouts/v3/modules/automations/runReasons.test.js` (alterar): Códigos novos.
- `frontend/src/layouts/v3/modules/monitor/WaitingPanel.test.jsx` (alterar): Textos mudam de sentido.
- `../Ia-Agents/claude/continuidade/core/queue.js` (alterar): Outro repositório: ignorar sessões marcadas como automação (depende da Q2).
- `../Ia-Agents/claude/continuidade/core/queue.test.sh` (alterar): Outro repositório: casos com e sem a marca.
- `../Ia-Agents/claude/continuidade/README.md` (alterar): Outro repositório: registrar a regra.

## Plano

### 1. Banco de conversas (entrega separada, sem depender de respostas)

- T1 (P): Escrever o teste que reproduz o travamento: escrita falha por trava, a mesma conexão lê, outra grava, e a escrita seguinte precisa funcionar.
- T2 (M, depois de T1): Criar `_write()` (trava, `BEGIN IMMEDIATE`, `rollback` em qualquer erro, inclusive cancelamento) e `_query()`, usados por todas as leituras e escritas. `clear()` e a troca de id viram uma escrita só. Cuidado: a trava não é reentrante. Reescrever o teste que protegia a regra antiga.

### 2. Vigia de continuidade (repositório Ia-Agents, depende da Q2)

- T3 (P): `queue.js` não enfileira quando existir `TASKNEXUS_AUTOMATION_RUN_ID` no ambiente. Testes com `unset` no início do script (C8) e nota no README.
- T4 (P, depois de T3): Copiar só `queue.js` para os 4 perfis do Claude, sem rodar o instalador (ele duplicaria o hook).

### 3. Retomada (depois do card 441 e da fase 1)

- T5 (M, depois de T2): Regras puras: espera só com recusa de limite e `resets_at` (até `resets_at` + 60 s), prazo de 8 dias (Q4), tentativas gastas sem contar esperas, chat a retomar e motivos de chat novo, derivados do histórico de tentativas, sem coluna nem migração. Horário além de 30 dias é ignorado (C10). Falha de conexão segue a regra C4.
- T6 (P, depois de T3, T4): Marcar o processo do CLI com `TASKNEXUS_AUTOMATION_RUN_ID` em todo chat de origem automação, com ou sem política, e remover a variável do ambiente na subida do backend. Vai na mesma entrega de T9.
- T7 (G, depois de T6): `ChatService.resume_unattended`: validar, fechar processo ocioso, rearmar a política, conferir a política antes de enviar e usar `followup`. Envia a mensagem de continuação se já houve trabalho, senão o comando original. Nunca apaga o histórico. Incluir C2 (reset ou `/clear` na espera), C3 (recusar mensagem da pessoa também depois de obter o processo) e C12 (sem vaga).
- T8 (M, depois de T7): Executor: chave de retomada na tentativa, erros de retomada, recusa da conversa (4xx sem trabalho feito, exceto 401, 403 e 429, ver C11) e detecção de chat ocupado. Tratar o turno que pode encerrar cedo (C1).
- T9 (G, depois de T5, T8): Runner: chat ocupado adia 60 s sem criar tentativa nem travar a fila; chat novo marca a tentativa como `abandoned` sem gastar; reinício preserva o horário. Incluir C5, C6 e C7.

### 4. API e telas

- T10 (P, depois de T9): Entregar `tries_used`, `limit_waits`, `limit_wait`, `chat_session_key`, `resumes_chat` e, para chat ocupado, `waiting_for_chat`, calculados no servidor.
- T11 (M, depois de T10): Telas e anúncios, só com os campos do servidor: espera por limite sem contador nem `Última falha`; `Esperando a conversa ficar livre.` quando o chat está ocupado (C5); prazo esgotado; aviso de chat novo com três motivos e um texto padrão; editor sem `chat novo` e `do zero` onde há retomada. Demais motores não mudam.

### 5. Validação real e instalação

- T12 (M, depois de T11): Testes contra o CLI real e roteiro na máquina: copiar o hook, desligar a tarefa agendada e esperar terminar qualquer retomada dela, mover (não apagar) da fila os itens de chats de automação (conferindo também ids antigos em `session_claude_ids`), instalar, reiniciar o backend, repetir a limpeza e religar a tarefa. De preferência sem execução ativa.

## Critérios de aceitação

- CA01: A tentativa 2 usa o mesmo chat, com `--resume`, e `Abrir chat` mostra as duas.
- CA02: No limite com horário informado, a execução espera até o retorno + 60 s e continua sozinha no mesmo chat.
- CA03: Com 0 tentativas extras, o limite não vira falha nem aparece em `Erros`.
- CA04: A espera por limite não gasta tentativa.
- CA05: Quando não há como retomar, abre um chat novo, conclui e registra o aviso.
- CA06: Falta de vaga numa retomada não apaga nada do chat.
- CA07: A tela não diz `chat novo` nem `do zero` onde há retomada.
- CA08: Durante a retomada, uma mensagem enviada pela pessoa é recusada com `automation_running`.
- CA09: Reiniciar o backend mantém o horário previsto e o chat.
- CA10: Durante a retomada o chat volta a aparecer nas listas.
- CA11: Chat de automação que bate no limite não cria item na fila do vigia; chat comum cria. Depende da Q2.
- CA12: Resposta em andamento no chat adia a retomada sem travar as outras automações.
- CA13: Passado o prazo desde o primeiro limite (8 dias, Q4), a execução termina com o motivo `limit_wait_expired` e um único aviso.
- CA14: Depois de uma escrita barrada por trava, o banco de conversas volta a gravar sem reiniciar.
- CA15: A retomada nunca roda com permissões mais amplas que as da execução original nem sem elas.
- CA16: Execuções que já estiverem em espera quando a mudança for instalada continuam funcionando.
- CA17: Para os demais motores, a tela continua informando que a nova tentativa recomeça do zero.
- CA18: Novo limite logo após retomar volta à espera sem gastar tentativa e sem reiniciar o prazo, e nenhum aviso de falha é enviado enquanto espera.

## Contingências

Decisões que o desenvolvimento toma sozinho.

- C1. Quando: O teste real mostrar dois resultados de turno para uma única mensagem (o CLI processa um aviso de tarefa pendente antes do pedido). Então: No primeiro turno retomado, só encerrar após `UNATTENDED_SETTLE_GRACE_SECONDS` sem turno novo, como já se faz com tarefas em segundo plano. Parar e perguntar se: 30 s não bastarem; alternativa a avaliar: chat novo quando havia shell aberto no corte.
- C2. Quando: Houver `session.reset` ou `session.id_changed` no chat depois do fim da última tentativa. Então: Tratar como `resume_unavailable`: chat novo com o comando original. Parar e perguntar se: Um `--resume` comum também emitir `session.id_changed`.
- C3. Quando: Sempre, ao implementar a retomada em chat existente. Então: Obrigatório: repetir a recusa `automation_running` depois de obter o processo do chat em `send` e, em `set_model` e `set_permission_mode`, dentro da trava da sessão. Testar a intercalação forçada.
- C4. Quando: A retomada falhar ao conectar (`resume_failed`). Então: Se o detalhe contiver `No conversation found`, chat novo. Qualquer outra falha é tolerada uma vez: manter o chat, adiar 60 s sem gastar tentativa; só na segunda seguida abrir chat novo. Parar e perguntar se: Exigir coluna nova no banco (contar pelas tentativas `abandoned` seguidas).
- C5. Quando: A execução for adiada porque o chat está ocupado. Então: Entregar `waiting_for_chat` e mostrar `Esperando a conversa ficar livre.` (confirmar a redação no design), não anunciar o adiamento e não contar como ocupado os shells já liberados (`released_shells`). Parar e perguntar se: Fechar o processo matar um shell que a pessoa quer manter; nesse caso, contar como ocupado.
- C6. Quando: Sempre, ao consultar se o chat está ocupado. Então: Consultar só quando houver chat a retomar, capturar qualquer exceção, registrar e seguir como não ocupado (a retomada confere de novo).
- C7. Quando: Sempre, ao gravar uma recusa de retomada. Então: Gravar a tentativa como `abandoned` já na primeira escrita; na subida, se a última tentativa for uma recusa de retomada, voltar para a fila sem gastar tentativa.
- C8. Quando: Sempre, nos testes do vigia. Então: Fazer `unset TASKNEXUS_AUTOMATION_RUN_ID` no início de `queue.test.sh` e definir a variável só nos casos novos.
- C9. Quando: Sempre, no teste real da marca. Então: Rodar com `CLAUDE_CONTINUIDADE_QUEUE_DIR` apontando para uma pasta temporária, para não criar item na fila real.
- C10. Quando: `resets_at` passar de agora + 30 dias. Então: Tratar como ausente (tentativa comum).
- C11. Quando: O primeiro turno retomado devolver 401 ou 403. Então: Tratar como `turn_failed`, como hoje, sem descartar o chat.
- C12. Quando: Sempre, ao iniciar o processo na retomada (vaga perdida na corrida). Então: Reutilizar `_unattended_start_failure` em `resume_unattended`, para não gastar tentativa.
- C13. Quando: A Q2 não for autorizada ou o hook faltar em algum dos 4 perfis. Então: Entregar só a correção do banco de conversas. Parar e perguntar se: Parar e reportar: não ativar a retomada.
- C14. Quando: Antes de integrar a retomada: teste real de corte por limite com um shell em segundo plano aberto. Então: Conferir quantos resultados de turno chegam e aplicar C1 se forem dois. Parar e perguntar se: O teste não puder ser feito: não integrar e reportar.
- C15. Quando: Antes de integrar a retomada: automação com lista de ferramentas. Então: Testar de verdade que uma ferramenta fora da lista é negada depois do `--resume`. Parar e perguntar se: A ferramenta for permitida: parar, não ativar a retomada.
- C16. Quando: Sempre, ao implementar C2, C3, C6, C7, C11 e C12. Então: Criar um teste para cada um; o plano de testes original não os cobre.
- C17. Quando: Chegar a hora das ações na máquina (tarefa agendada, fila, cópia do hook). Então: Com a opção A da Q2 aprovada, o desenvolvimento executa os passos, salvo se o dono disser que prefere executá-los; nesse caso, entregar o roteiro com comandos prontos. Parar e perguntar se: Sem aprovação da Q2, ou dono que ficou de executar e ainda não executou: não ativar a retomada.

## Riscos

- Retomar uma conversa cortada no meio de uma ação ainda não foi testado no TaskNexus e pode repetir comandos, commits ou cards. Mitigação: Mensagem de continuação pede para conferir antes de agir; testes reais antes de ativar.
- Com `Aprovar tudo`, o que foi escrito ou lido durante a espera entra no contexto de uma execução sem supervisão. Mitigação: Informado na Q3; toda ferramenta continua passando pela política da automação.
- O vigia deixa de retomar limite no passo `Ao finalizar`, erro do servidor com tentativas esgotadas e chat continuado à mão. Mitigação: A tela mostra a falha ou o aviso nos dois primeiros.
- Aprovação pendente ou tarefa em segundo plano que não termina adia a retomada indefinidamente; o prazo de 8 dias não é avaliado no adiamento. Mitigação: Fica visível em `Em espera` e dá para cancelar; ver C5.
- Limpeza incompleta da fila do vigia por causa de ids de sessão trocados. Mitigação: Consultar também `session_claude_ids`.
- Uma retomada do vigia já em andamento continua mesmo com a tarefa agendada desligada (até 30 minutos). Mitigação: Esperar o processo `claude -r` terminar antes de limpar a fila.
- Chat em que a pessoa escreveu volta a sumir das listas no fim da execução. Mitigação: Continua acessível por `Abrir chat`.
- Mensagem enviada bem no momento em que a retomada fecha o processo ocioso se perde. Mitigação: A tela mostra `Não enviada` e a pessoa reenvia.
- O card 441 ainda não está no `main` e mexe na fila do runner. Mitigação: Entrar depois dele; o adiamento deve devolver a vaga da automação.
- A economia de tokens é menor do que o card sugere. Mitigação: Nenhum texto promete retomada sem custo.

## Fora de escopo

- Reaproveitar o chat entre disparos diferentes do agendamento (salvo se a Q1 mudar).
- Retomada e espera por limite para Codex e Gemini/agy; Cursor e modo terminal.
- Trocar de agente ou modelo automaticamente ao bater o limite.
- Tentar de novo o passo `Ao finalizar`.
- Espera por limite em chats interativos.
- Bloquear o chat durante a espera e criar colunas ou migração novas (salvo se a Q3 mudar o bloqueio).
- Espera sem gasto para erro 429 sem horário de retorno: continua como tentativa comum.

## Testes

- Regras puras: limite com e sem horário, tentativas gastas preservadas, segundo limite não reinicia o prazo, prazo estourado ou horário vencido, chat a retomar com tentativa abandonada, recusa e troca de agente.
- Integração com motores falsos: mesma chave e mesma política, limite com 0 extras, chat ocupado sem travar outra automação, sem vaga sem perda de eventos, chat novo único sem laço, turno aberto antes da mensagem não encerra, marca presente só em chat de automação.
- Falha de conexão segue C4: a primeira mantém o chat; só a segunda seguida (ou conversa inexistente) abre chat novo.
- Casos adicionais: reset ou `/clear` na espera, mensagem concorrente com a retomada, exceção ao consultar o chat, queda entre gravações, 401 e 403, sem vaga na corrida.
- Real, contra o CLI, antes de integrar: matar o processo com ferramenta em curso e com shell em segundo plano e retomar; corte por limite com shell aberto; ferramenta fora da lista negada após o `--resume`; o hook enxerga a marca (usando fila temporária).
- O `pytest` precisa usar o Python do `.venv`; o Python global dá falso sucesso. Não há lint, typecheck nem CI.

Comandos:

```bash
backend/.venv/Scripts/python.exe -m pytest -q
cd frontend && npm test
cd frontend && npm run build
cd ../Ia-Agents && bash claude/continuidade/core/queue.test.sh
cd ../Ia-Agents && bash claude/continuidade/core/watcher.test.sh
```
