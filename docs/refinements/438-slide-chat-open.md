# Card 438: Abrir o chat a partir de Projetos sem trocar de tela

Ao abrir um chat a partir de Projetos, a caixa da lista desliza e encolhe até a coluna lateral do chat, e o conteúdo troca por esmaecimento para o painel de chat de hoje; o endereço continua acompanhando o chat. O clique na notificação da aba aberta passa a abrir o chat. Só frontend da V3; o plano é provisório até o dono responder às quatro dúvidas.

Status: **rascunho, aguardando 4 respostas** (2026-12-26). Nada implementado. O plano assume a opção recomendada de cada pergunta.

## Perguntas em aberto

### 1. Quando você abre um chat a partir de Projetos, a lista desliza e encolhe para a esquerda. O que ela deve mostrar no fim?

- A) A lista que já existe hoje ao lado do chat, levando a busca e as pastas que você tinha fechado. A caixa da lista encolhe de verdade, mas os chats individuais não encolhem um a um: o conteúdo troca suavemente por esmaecimento. Terminais (Codex, por exemplo) continuam aparecendo só em Projetos. É a obra menor.
- B) A mesma lista da tela de Projetos, só que mais estreita, com os mesmos itens acompanhando o movimento. É uma obra bem maior, com mais risco de quebrar o que funciona hoje, e o plano de trabalho precisaria ser trocado.

Recomendação: A: termina igual à tela do chat, como você pediu, é bem menor e dá para desfazer ou evoluir para B depois. Esta resposta vale para quase todo o trabalho; só o histórico e a notificação não dependem dela.

### 2. O endereço no navegador pode continuar mudando quando o chat abre, mesmo que a tela pareça a mesma?

- A) Sim. As notificações, o botão voltar, o recarregar e o link do chat continuam funcionando.
- B) Não, o endereço fica parado em Projetos. Recarregar, voltar, copiar o link e a memória do menu lateral teriam de ser refeitos, com um novo planejamento.

Recomendação: A: dá a sensação de mesma tela sem quebrar o que já funciona.

### 3. No tablet, como a tela deve ficar depois de abrir o chat?

- A) Como hoje: a conversa ocupa a tela e a lista vai embora, saindo pela esquerda; ela volta pelo botão "Chats". Você não verá a lista ficar ao lado.
- B) Lista estreita e conversa lado a lado, com menos espaço para a conversa. Muda o desenho do chat no tablet e acrescenta trabalho.

Recomendação: A: é a tela de chat de hoje nessa largura, e em pé a conversa ficaria apertada com a lista ao lado. Se você usa mais o tablet e quer ver os dois juntos, escolha B.

### 4. Você abriu um chat e, pela lista ao lado, passou para outro. O que o botão voltar do navegador ou do aparelho deve fazer?

- A) Ir direto para Projetos.
- B) Voltar para o chat anterior, como é hoje.

Recomendação: A: combina com a ideia de uma tela só. Esta resposta bloqueia apenas a mudança no histórico; o restante do trabalho não depende dela.

## O quê

- Abrir um chat a partir de Projetos (linha, menu, faixa de quem espera, "Abrir sessão" e chat novo) passa a ter uma transição: a caixa da lista desliza e encolhe de verdade até a coluna de 272px e as linhas dentro dela trocam por esmaecimento. Os chats não encolhem um a um.
- A transição usa View Transitions sobre as duas telas atuais, mantendo o painel de chat de hoje. O CSS padrão do navegador não serve: sem geometria própria o texto estica e borra e a lista passa por cima de outras partes da tela.
- Só há transição de Projetos para o chat. Troca de chat para chat, link, push, recarga, outros módulos e o voltar do navegador ficam sem ela.
- Antes de iniciar, medir a caixa da lista de Projetos, recortada pela área visível de `.v3-main-column` (abaixo da barra do topo, se ela ainda existir na base), e a altura da linha clicada; gravar em variáveis CSS no `<html>` a posição, a largura, a altura e o deslocamento da imagem antiga.
- Dar `view-transition-name: v3-chat-list` a um elemento de cada lado, só durante a transição: em Projetos, o `.v3-folders__sheet` dentro de `.v3-ws-chats` (nunca o seletor solto, que existe nas duas telas); no chat, `.v3-chat-list`.
- Dentro do callback da transição: `flushSync(() => navigateNow(to))`, alinhar a rolagem do painel à linha clicada, nomear o destino e marcar o modo no `<html>`: `inline`, `exit` (sem lista na tela) ou `phone`.
- Geometria só em CSS, com `@keyframes`; não usar `element.animate()` nos pseudo-elementos. As imagens antiga e nova têm duração própria (no teste, 120ms com 50ms de atraso funcionou).
- Um temporizador (duração + 200ms) chama `skipTransition()`. No fim, com sucesso ou não, limpar nomes, variáveis e marcação, e tratar a rejeição de `ready`.
- O painel do chat chega com a busca, os chips e as pastas recolhidas de Projetos (cópia só de ida), sem piscar para uma lista incompleta nem trocar títulos já lidos.
- Trocar de chat pela lista mantém a rolagem dela. Se o dono escolher a opção A na dúvida sobre o voltar, o voltar depois da troca leva a Projetos.
- Clicar na notificação da aba aberta foca a janela e abre o chat; o push continua funcionando como hoje.
- Navegador sem suporte ou com redução de movimento ativa: troca imediata, com o mesmo estado final.

## Por quê

Abrir um chat hoje parece ir para outra tela: tudo o que estava em Projetos some e outra composição aparece. O dono quer continuidade visual (a lista vai para a esquerda, estreitando, e a conversa aparece ao lado), sem perder o clique nas notificações que abre o chat.

## Onde

- `frontend/src/layouts/v3/AppV3.jsx` (alterar): Ligar a transição no `navigate` do shell, escrever `data-v3-route` em `useLayoutEffect` e usar `replace` na troca de chat pela lista
- `frontend/src/layouts/v3/ProjectsViewContext.jsx` (alterar): Guardar o último registro e a última lista de agentes lidos por Projetos
- `frontend/src/layouts/v3/chatOpenTransition.js` (criar): Helper da transição: detecção, medição, `flushSync`, modos, temporizador e limpeza
- `frontend/src/layouts/v3/chatOpenTransition.css` (criar): Geometria da transição nos modos `inline`, `exit` e `phone`, só com tokens existentes
- `frontend/src/layouts/v3/modules/projects/useWorkspaceRegistry.js` (alterar): `initialIndex` opcional (o hook também é usado por Board, Artefatos e Automações)
- `frontend/src/layouts/v3/modules/projects/useProjectsOverview.js` (alterar): Passar a devolver os agentes
- `frontend/src/layouts/v3/modules/projects/ProjectsScreen.jsx` (alterar): Entregar registro e agentes lidos ao contexto da view
- `frontend/src/layouts/v3/modules/chat/ChatScreen.jsx` (alterar): Semear registro e agentes, copiar filtros na chegada, preservar títulos e rolagem, foco e anúncio
- `frontend/src/layouts/v3/modules/chat/ChatList.jsx` (alterar): Preservar a rolagem da lista ao trocar de chat
- `frontend/src/layouts/v3/modules/chat/useFirstMessages.js` (alterar): Manter acima de `ChatView` os títulos já lidos
- `frontend/src/layouts/v3/modules/chat/panelSeed.js` (criar): Função pura da cópia de filtros e pastas de Projetos para o painel
- `frontend/src/layouts/v3/sessions/ProjectsSessionsProvider.jsx` (alterar): `onclick` na notificação da aba aberta
- `frontend/src/layouts/v3/chatOpenTransition.test.js` (criar): Testes do helper da transição
- `frontend/src/layouts/v3/chatOpenTransition.css.test.js` (criar): Guarda que só aceita `transform` nos `@keyframes` usados por `::view-transition-*`
- `frontend/src/layouts/v3/AppV3.chatOpen.test.jsx` (criar): Testes de integração da abertura
- `frontend/src/layouts/v3/modules/chat/panelSeed.test.js` (criar): Testes da cópia de filtros
- `frontend/src/layouts/v3/modules/projects/useWorkspaceRegistry.test.jsx` (alterar): Casos de `initialIndex`
- `frontend/src/layouts/v3/sessions/ProjectsSessionsProvider.notifications.test.jsx` (alterar): Casos do clique na notificação da aba
- `frontend/src/layouts/v3/fixedPositioningInvariantV3.test.js` (alterar): Incluir os arquivos novos em `V3_CHAIN_SOURCES`
- `frontend/src/layouts/v3/fixedPositioningInvariantChat.test.js` (alterar): Incluir `panelSeed.js`, se ele entrar na lista
- `frontend/src/layouts/v3/AppV3.chatOrigin.test.jsx` (alterar): Depende da dobra de pastas na chegada, que muda por decisão
- `frontend/src/layouts/v3/AppV3.chatBackArrow.test.jsx` (alterar): O caso de troca de chat depende da dobra na chegada
- `frontend/src/layouts/v3/modules/chat/ChatScreen.chatPanel.test.jsx` (alterar): Depende da dobra na chegada
- `frontend/src/layouts/v3/modules/chat/ChatScreen.workspaceColumn.test.jsx` (alterar): Depende da dobra na chegada
- `frontend/src/layouts/v3/modules/chat/ChatScreen.workspaceColumn.qa.test.jsx` (alterar): Depende da dobra na chegada

## Tarefas

### Fase 0: base e prova

- **T0** (P): Partir da base com a pilha de PRs integrada, nesta ordem: card 427 (#80), card 428 (#81, remove a barra do topo e traz o assistente flutuante e o `StatusAnnouncer`), card 429 (#85), card 430 (#86, que também traz o card 426, #82), card 433 (#87) e card 434 (#88); e com o card 423, que corre à parte (#89 e a branch local `feat/chat-fast-reopen-card-423`, sem PR). Reconferir símbolos, a barra do topo e o assistente flutuante. Se a fila não entrar, só o histórico e a notificação podem ser adiantados, a partir da base do card 427.
- **T1** (M): Prova que decide se o trabalho segue, em branch descartável, com versão mínima do helper e do CSS da transição. Usar `build:v3` e a instância de teste; abrir um chat e um terminal, com a maior lista real, no desktop e no tablet do dono, em pé e deitado; comparar `--v3-dur-base` (220ms) com `--v3-dur-slow` (360ms); resolver a saída sobre o menu lateral e a entrada no celular. Passa se: não há quadro em branco nem texto esticado; a lista não cobre o menu lateral nem a barra do topo (se ainda existir); o terminal ocupa a coluna sem corte; o primeiro toque após o fim responde; não trava de forma visível em 3 de 5 tentativas; o assistente flutuante não pisca nem some. Diferença de conteúdo da lista não reprova. Se falhar após uma correção, parar e reportar, sem migrar para a lista única por conta própria. Depende de T0.

### Fase 1: lista estável na chegada

- **T4** (M): Guardar no contexto da view (não em variável de módulo) o último registro e a última lista de agentes lidos por Projetos e semear o chat com eles. `useWorkspaceRegistry` ganha `initialIndex` opcional; o chat continua lendo de novo uma vez; `useProjectsOverview` passa a devolver os agentes. Depende de T1.
- **T5** (M): Cópia de ida. Na primeira `ChatView` de uma visita vinda de Projetos, copiar para a chave `panel:`, em `useLayoutEffect` e no lugar da dobra da chegada, `q` (como `query`), `state`, `recent` e `collapsed` (de `columnKeyForScope(escopo)`). Não copiar nem apagar "Pasta" e "Só quem espera você". Outras origens mantêm a dobra de hoje; a escolha feita no painel continua com `markPickedInPanel`. Revisar os testes que dependiam da dobra na chegada, inclusive `ChatScreen.workspaceColumn*`. Depende de T4.
- **T6** (P): Títulos de chat sem nome: manter acima de `ChatView` o que `useFirstMessages` já leu, para não piscar a cada troca, com o limite de 20 consultas mantido. Depende de T1.
- **T7** (P): Preservar a rolagem da lista ao trocar de chat (hoje ela remonta), com `columnState.scrollTop` na chave `panel:`. Depende de T5.

### Fase 2: transição de abertura

- **T2** (M): Helper da transição: detecção de suporte, movimento reduzido, medição recortada, `flushSync` no callback, modos `inline`, `exit` e `phone`, temporizador com `skipTransition()`, tratamento de `ready` rejeitado e limpeza. Sem suporte, chama a navegação de forma síncrona. Depende de T1.
- **T3** (M): CSS da transição nos modos `inline`, `exit` e `phone`, só com tokens existentes: `@keyframes` no grupo `v3-chat-list` (posição, largura e altura, com `overflow: clip` e fundo de superfície), imagens antiga e nova sem distorção (`width/height: auto`, `max-width: none`, `mix-blend-mode: normal`), com duração própria e a antiga deslocada por `top: var(--vt-shift)`. Seguir o esqueleto da seção 3 de `planejamento/07-arbitro.md`. Depende de T2.
- **T8** (M): Ligar no `navigate` do shell, dentro de `runGuarded`, só de `workspace` para `chat` (linha, menu, faixa de espera, "Abrir sessão" e chat novo). `data-v3-route` passa a `useLayoutEffect`. Conferir chat novo e fechamento de diálogos, porque com suporte a navegação deixa de ser síncrona ao clique. Depende de T2, T3, T5.
- **T9** (M): Linha clicada na mesma altura no painel (sem linha de origem, a um terço do topo). Foco no título do chat com `preventScroll` (o terminal mantém o dele). Anúncio "Conversa aberta: {título}" pelo anunciador da base nova, sem falar em dobro. Depende de T8.
- **T10** (P): Manter o assistente flutuante e os avisos acima da lista durante o efeito (nome próprio só na transição), se a prova mostrar que são cobertos. Depende de T8.
- **T11** (P): Guardas: incluir os arquivos novos nas listas de cadeia e criar a guarda que varre `@keyframes` e só aceita `transform` nos usados por `::view-transition-*`. Depende de T3.

### Fase 3: histórico e notificação

- **T12** (P): Só fazer se o dono escolher A na dúvida sobre o voltar. Escolher outro chat na lista, na gaveta ou na vista de lista do celular usa `replace`; aviso, notificação e chat novo continuam com `push`. O `AppV3` passa `replace` como prop opcional; sem ela, vale `openChat`, como hoje. Cobrir com o caso "abrir A, trocar para B e voltar leva a Projetos". Depende de T0.
- **T13** (P): Exige o card 427 na base. `onclick` na notificação da aba: foca a janela, fecha o aviso e abre a chave se for chat, chat oculto ou terminal conhecido; o resto vai a Projetos. `notify()` pode devolver `null`. Não tocar em `sw.js` nem em `notifier.js`.
- **T14** (P): Conferência manual do push com a app aberta e fechada, e da V2 com `/?session=`. Depende de T0.

## Critérios de aceitação

- **CA01**: Em telas de 1280px ou mais, a caixa da lista se move e estreita até 272px, com o conteúdo esmaecendo para o painel do chat. Sem quadro em branco, texto esticado ou sobreposição no menu lateral e na barra do topo (se ainda existir). Nada muda depois do fim, salvo título de chat sem nome lido pela primeira vez.
- **CA02**: Em 768 a 1279px, a lista sai pela esquerda sem cobrir o menu lateral; a conversa ocupa a largura; "Chats" abre a gaveta.
- **CA03**: Em 767px ou menos, a conversa entra deslizando e ocupa a tela; "Chats" continua mostrando a lista.
- **CA04**: Com o painel de chats oculto pela preferência, a conversa abre em largura total e a preferência não muda.
- **CA05**: Tocar outro chat na lista lateral troca só a conversa, e a lista preserva a rolagem.
- **CA06**: Ao voltar, a busca, os filtros e as pastas recolhidas de Projetos estão como antes, mesmo que o painel tenha sido alterado. A rolagem de Projetos não faz parte desta entrega.
- **CA07**: Com um push recebido, tocar nele com a app aberta e com a app fechada abre aquele chat.
- **CA07b**: Clicar na notificação da aba aberta foca a janela e mostra aquele chat.
- **CA08**: Recarregar com o chat aberto mostra o mesmo chat.
- **CA09**: Com redução de movimento ativa, ou em navegador sem suporte à transição, a troca é imediata, sem deslocamento animado, com o mesmo estado final.
- **CA10**: Ao abrir um chat de terminal, o terminal fica ajustado à coluna; ao abrir um chat com rascunho, o rascunho fica intacto.
- **CA11**: O painel chega com a busca, os chips e as pastas recolhidas de Projetos; os filtros "Pasta" e "Só quem espera você" não vão.
- **CA12**: Ao abrir, o foco vai para o título do chat. Ao fechar, o foco vai para o título de Projetos, como hoje.
- **CA14**: Na V2, `/?session=<chave>` continua abrindo a sessão.
- **CA15**: Os cliques voltam a responder em até a duração da transição mais 200ms, inclusive se ela falhar.

## Fora de escopo

- Movimento inverso ao fechar o chat, restauração da rolagem de Projetos e foco na linha de origem (segunda entrega; antes dela é preciso guardar a lista lida, senão a volta mostraria o carregamento)
- Unificar as duas listas (a mesma lista nas duas telas), salvo se o dono escolher B na primeira dúvida
- Terminais no painel ao lado do chat: continuam só em Projetos, e um terminal aberto não aparece marcado no painel
- Criar os filtros "Pasta" e "Só quem espera você" no painel do chat
- Lista e conversa lado a lado no tablet, salvo se o dono escolher B na dúvida sobre o tablet
- Animar aberturas vindas de Automações, Monitor, Artefatos, visualizador, link ou push
- Qualquer mudança visível na V2, no backend, no conteúdo das notificações, em `sw.js` ou em `notifier.js`
- Redesenhar a tela de chat, o cabeçalho de Projetos ou o conteúdo das linhas

## Contingências pré-autorizadas

- **C1**: quando O card 434 ou o card 423 não estiverem na `main` quando o desenvolvimento começar Então Adiantar só o histórico e a notificação (T12, T13 e T14), a partir da base do card 427; a T12 ainda depende da resposta sobre o voltar Parar e reportar se: Pedirem o restante sobre a `main` antiga
- **C2**: quando A prova na app real falhar em algum critério de aprovação (diferença de conteúdo da lista não conta) Então Fazer uma correção e repetir a prova Parar e reportar se: Falhar de novo: parar e reportar, sem migrar para a lista única por conta própria
- **C3**: quando `document.startViewTransition` não existir ou houver redução de movimento Então Trocar na hora, com o mesmo estado final, sem criar uma segunda animação de reserva
- **C4**: quando O registro ainda não tiver sido lido ao abrir o chat (por exemplo, por link ou push) Então Abrir sem animação, como hoje
- **C5**: quando O chat for aberto a partir de Projetos Então Copiar busca, chips e pastas recolhidas na chegada, em `useLayoutEffect` do `ChatView` (não antes de navegar), de `q` para `query`; não copiar nem apagar "Pasta" e "Só quem espera você"; outras origens mantêm a dobra de hoje
- **C6**: quando O dono escolher ir direto a Projetos no voltar Então Usar `replace` só quando o chat é escolhido na lista lateral, na gaveta ou na vista de lista do celular; aviso, notificação e chat novo continuam com `push`; o botão "‹" fica como hoje, sem `history.back()`
- **C7**: quando Durante o movimento houver redimensionamento, rotação, voltar ou nova abertura, ou a transição não terminar no tempo previsto Então Concluir a transição na hora e aplicar o novo estado (no redimensionamento e na rotação o navegador já a encerra); o temporizador (duração + 200ms) chama `skipTransition()` e a limpeza sempre roda Parar e reportar se: A tela final ficar incorreta
- **C8**: quando Na prova, a abertura com a maior lista real travar de forma visível em 3 de 5 tentativas Então Fazer uma correção e repetir; não contornar desligando a animação em uma faixa de largura Parar e reportar se: Continuar travando: parar e reportar
- **C10**: quando A notificação da aba for clicada Então Focar a janela, fechar o aviso e abrir a chave se for chat, chat oculto ou terminal conhecido; o resto vai a Projetos; o push de terminal continua indo a Projetos Parar e reportar se: For preciso mexer em `sw.js` ou `notifier.js`
- **C11**: quando O chat for fechado Então Manter o foco no título de Projetos, como hoje, sem movimento inverso
- **C13**: quando Falhar um destes testes: `AppV3.{backRestore,chatBack,chatBackCleanup,chatBackArrow.qa,pushLink*,moduleMemory*}`, `ChatScreen.backNavigation`, `ChatScreen.agentsFailure`, `ChatList*` ou `ProjectsScreen*` Então Tratar como regressão e corrigir o código Parar e reportar se: Só passar mudando a expectativa do teste
- **C14**: quando Na saída do tablet, a lista passar por cima do menu lateral Então Reduzir a largura do grupo até 0 com a imagem antiga presa à direita, para recortar na borda do palco; alternativa: nomear o menu lateral e pôr o grupo dele acima Parar e reportar se: A sobreposição continuar após a correção: parar e reportar
- **C15**: quando A transição parecer distorcida (texto esticado, lista sobre outras partes) ou uma animação presa impedir o término Então Conferir a geometria própria em `@keyframes`, a duração própria das imagens antiga e nova (o grupo com `animation: none` zera a delas) e que não há `element.animate()` nos pseudo-elementos Parar e reportar se: Continuar após a correção na prova: parar e reportar

## Suposições adotadas

- As quatro dúvidas estão sem resposta. O plano segue provisoriamente a opção A em todas, e nada está aprovado.
- Se o dono escolher a mesma lista de Projetos encolhendo, vale o plano do TL, com as lacunas apontadas pelo pre-mortem resolvidas antes; aproveitam-se T0, T6, T12, T13, T14 e a parte da T4 que guarda registro e agentes, e T1, T2, T3, T5, T7, T8, T10 e T11 são descartadas (T9 é refeita).
- Se o dono quiser lista e conversa lado a lado no tablet, acrescentar uma tarefa M que muda a regra de gaveta ou coluna em `ChatScreen` e o CSS de 768 a 1279px, e rever `ChatScreen.{drawer,responsive}`.
- A barra do topo citada em etapas anteriores sai com o card 428 (#81), e não com o 430; onde a transição a menciona, vale só se ela ainda existir na base.
- O protótipo anexado ao card mostra a caixa da lista encolhendo com o conteúdo trocando por esmaecimento. Ele também mostra o movimento de volta, que ficou para uma segunda entrega; as medidas e tempos finais valem os deste documento.
- O resultado esperado pelo dono para as notificações é que o clique abra o chat; incluir a notificação da aba aberta é interpretação.
- Push com a app aberta continua recarregando a página, sem animação.
- Só a V3 usa a transição; não foi encontrado invólucro nativo (o uso é navegador ou PWA).
- Os tamanhos das tarefas são estimativa por leitura do código.
- O card 427 (#80, em revisão) altera `AppV3.jsx`, `ProjectsSessionsProvider.jsx` e um teste de guarda que este trabalho também altera; ele precisa entrar antes.

## Riscos

- Safari/iPad, Firefox, Android, a app real e o desempenho no tablet não foram testados; a prova foi em página sintética no Chromium do desktop. Mitigação: Fazer a prova (T1) no aparelho do dono antes das demais tarefas; ela depende de o dono disponibilizar o tablet.
- O conteúdo da lista pular logo após o movimento (registro, agentes ou títulos ainda carregando). Mitigação: Entregar a fase da lista estável antes da transição; CA01 cobre.
- O dono esperar cada chat encolhendo. Mitigação: A primeira dúvida diz isso claramente; mostrar o resultado da prova antes de seguir.
- Na saída do tablet, a lista passou por cima do menu lateral no teste; ainda sem solução provada. Mitigação: Resolver na prova: reduzir a largura do grupo até 0 com a imagem antiga presa à direita, ou nomear o menu lateral e pôr o grupo dele acima.
- No celular, a conversa entrando pela direita não foi testada. Mitigação: Resolver na prova, com nome próprio em `.v3-chat-panel`.
- Com 220ms e a curva atual a caixa já está em 428px aos 70ms; o dono pode perceber como troca seca. Mitigação: Comparar 220 e 360ms na prova.
- Dependência da fila de PRs, que mexe nos mesmos arquivos. A barra do topo é removida pelo card 428 (#81), não pelo 430; o 430 (#86) está empilhado sobre 428 e 429, e o 434 (#88) sobre 433 e 430. O card 423 altera `ChatScreen` em duas frentes (#89 e a branch local `feat/chat-fast-reopen-card-423`, sem PR). O #90 é só backend e não interfere. Mitigação: Tarefa T0: partir da base integrada e reconferir símbolos e medidas.
- O assistente flutuante trazido pelo card 428 (posição fixa) pode piscar, sumir ou ficar coberto durante a transição. Mitigação: Conferir na prova; se for coberto, fazer a T10.
- Os cliques ficam bloqueados durante toda a transição (`pointer-events: none` não resolveu no teste). Mitigação: Temporizador com `skipTransition()` e CA15.
- Com suporte à transição, a navegação deixa de ser síncrona ao clique. Mitigação: Conferir chat novo e fechamento de diálogos na T8.
- Pelo que o planejamento sabe da plataforma (não verificado no aparelho), a notificação criada pela página não funciona no Chrome Android nem no Safari do iOS; no tablet, abrir pela notificação dependeria do push. Mitigação: Conferir a notificação da aba no desktop e o push no tablet (T14).
- Com push assinado, a notificação da aba e o push usam a mesma etiqueta e o teste pode dar falso positivo. Mitigação: Testar o clique na notificação da aba em aparelho sem push assinado.
- `npm run build` grava `frontend/dist`, que a produção serve ao vivo. Mitigação: Usar somente `npm run build:v3`.

## Estratégia de testes

- `chatOpenTransition.test.js`: sem suporte navega na hora; movimento reduzido não chama a API; a navegação ocorre dentro do callback; `ready` rejeitado não impede a troca; a limpeza sempre roda; o temporizador chama `skipTransition`; modos corretos.
- `chatOpenTransition.css.test.js`: `transform` só em `@keyframes` usados por `::view-transition-*`.
- `panelSeed.test.js`: `q` vira `query`; "Pasta" não vai; escopos todos, um projeto e "Sem projeto".
- `AppV3.chatOpen.test.jsx`, com `document.startViewTransition` falso: abre com transição só a partir de Projetos (chat para chat, link, push e outros módulos não); o painel já tem filtros e pastas no primeiro quadro; Projetos intacto na volta; se o dono escolher A na dúvida sobre o voltar, A para B e voltar leva a Projetos.
- Casos novos em `ProjectsSessionsProvider.notifications.test.jsx` e em `useWorkspaceRegistry.test.jsx` (`initialIndex`).
- Devem passar sem edição: `AppV3.{backRestore,chatBack,chatBackCleanup,chatBackArrow.qa,pushLink*,moduleMemory*}`, `ChatScreen.backNavigation` (uma leitura do registro), `ChatScreen.agentsFailure`, `ChatList*` e `ProjectsScreen*`.
- Manual (o jsdom não verifica nada visual): 390, 768, 1024, 1280 e 1440px; tablet em pé e deitado; terminal; rascunho; painel oculto; visualizador ancorado; girar no meio; notificação da aba em aparelho sem push assinado.
- Rodar uma suíte completa por vez. Comandos a partir de `frontend/`.

## Verificação

- `npm test -- src/layouts/v3 src/hooks`
- `npm test`
- `npm run build:v3`
