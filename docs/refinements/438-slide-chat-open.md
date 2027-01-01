# Card 438: Abrir o chat a partir de Projetos sem trocar de tela

Ao abrir um chat a partir de Projetos, a caixa da lista desliza e encolhe até a coluna lateral do chat, e o conteúdo troca por esmaecimento para o painel de chat de hoje; o endereço continua acompanhando o chat. O clique na notificação da aba aberta passa a abrir o chat. Só frontend da V3, sobre a `main` em `18026b0`. O dono decidiu as quatro dúvidas em 2026-12-28.

Status: **refinado** (2026-12-28), sobre a `main` em `18026b0`. Nada implementado.

## Decisões do dono

### 1. Quando você abre um chat a partir de Projetos, a lista desliza e encolhe para a esquerda. O que ela deve mostrar no fim?

Decisão: No fim do movimento aparece a lista que já existe ao lado do chat (o painel de chat atual), com a busca e as pastas recolhidas de Projetos. A caixa da lista desliza e encolhe, e o conteúdo troca por esmaecimento. A lista única está descartada.

### 2. O endereço no navegador pode continuar mudando quando o chat abre, mesmo que a tela pareça a mesma?

Decisão: Sim, o endereço continua acompanhando o chat.

### 3. No tablet, como a tela deve ficar depois de abrir o chat?

Decisão: No tablet fica como hoje: a conversa em largura total; a lista sai pela esquerda e volta pelo botão "Chats".

### 4. Você abriu um chat e, pela lista ao lado, passou para outro. O que o botão voltar do navegador ou do aparelho deve fazer?

Decisão: Depois de trocar de chat pela lista, o voltar vai direto a Projetos, sem passar pelo chat anterior.

## O quê

- Abrir um chat a partir de Projetos (linha, menu, "Abrir sessão" da faixa de quem espera e chat novo) passa a ter uma transição: a caixa da lista desliza e encolhe de verdade até a coluna de 272px e as linhas dentro dela trocam por esmaecimento. Os chats não encolhem um a um.
- A transição usa View Transitions sobre as duas telas atuais, mantendo o painel de chat de hoje. O CSS padrão do navegador não serve: sem geometria própria o texto estica e borra e a lista passa por cima de outras partes da tela.
- Só há transição da tela de Projetos para o chat. Aberturas que não partem de Projetos (Dashboard, Automações, Artefatos, link, push, recarga), a troca de chat para chat e o voltar do navegador ficam sem ela. Estando em Projetos, abrir pelo assistente, pelo "Ver" do visualizador ou pela notificação da aba anima como o clique na linha.
- Antes de iniciar, medir a caixa da lista de Projetos, recortada pela área visível de `.v3-main-column`, e a altura da linha clicada; gravar em variáveis CSS no `<html>` a posição, a largura, a altura e o deslocamento da imagem antiga.
- Dar `view-transition-name: v3-chat-list` a um elemento de cada lado, só durante a transição: em Projetos, o `.v3-folders__sheet` dentro de `.v3-ws-chats` (nunca o seletor solto, que existe nas duas telas); no chat, `.v3-chat-list`.
- Dentro do callback da transição: `flushSync(() => navigateNow(to))`, alinhar a rolagem do painel à linha clicada, nomear o destino e marcar o modo no `<html>`: `inline`, `exit` (sem lista na tela) ou `phone`.
- Geometria só em CSS, com `@keyframes`; não usar `element.animate()` nos pseudo-elementos. As imagens antiga e nova têm duração própria (no teste, 120ms com 50ms de atraso funcionou).
- Um temporizador (duração + 200ms) chama `skipTransition()`. No fim, com sucesso ou não, limpar nomes, variáveis e marcação, e tratar a rejeição de `ready`.
- O painel do chat chega com a busca, os chips e as pastas recolhidas de Projetos (cópia só de ida), sem piscar para uma lista incompleta nem trocar títulos já lidos.
- Depois de trocar de chat pela lista, o voltar não passa pelo chat anterior: leva à tela de onde a conversa foi aberta (Projetos, quando aberta de lá; Dashboard, quando aberta de lá). Sem tela anterior conhecida (link, push, recarga), o voltar continua como hoje.
- Clicar na notificação da aba aberta foca a janela e abre o chat; o push continua funcionando como hoje.
- Navegador sem suporte ou com redução de movimento ativa: troca imediata, com o mesmo estado final.
- A troca também é imediata quando não há lista visível para animar (carregando, sem chats, filtro sem resultado, lista rolada para fora) ou quando a sessão é aberta de dentro de "Gerenciar pastas". O chat novo mantém a transição quando houver lista visível.
- Durante a abertura, o robô e a janela do assistente e os avisos continuam visíveis acima da lista.

## Por quê

Abrir um chat hoje parece ir para outra tela: tudo o que estava em Projetos some e outra composição aparece. O dono quer continuidade visual (a lista vai para a esquerda, estreitando, e a conversa aparece ao lado), sem perder o clique nas notificações que abre o chat.

## Onde

- `frontend/src/layouts/v3/AppV3.jsx` (alterar): Ligar a transição no `navigate` do shell, mantendo-o estável, e escrever `data-v3-route` em `useLayoutEffect`, e passar `replace` ao chat para a troca pela lista
- `frontend/src/layouts/v3/ProjectsViewContext.jsx` (alterar): Guardar o último registro e a última lista de agentes lidos por Projetos
- `frontend/src/layouts/v3/chatOpenTransition.js` (criar): Helper da transição: detecção, medição, `flushSync`, modos, temporizador e limpeza
- `frontend/src/layouts/v3/chatOpenTransition.css` (criar): Geometria da transição nos modos `inline`, `exit` e `phone`, só com tokens existentes
- `frontend/src/layouts/v3/modules/projects/useWorkspaceRegistry.js` (alterar): `initialIndex` opcional (o hook também é usado por Board, Artefatos, Automações, Dashboard e `AttentionProvider`)
- `frontend/src/layouts/v3/modules/projects/useProjectsOverview.js` (alterar): Passar a devolver os agentes
- `frontend/src/layouts/v3/modules/projects/ProjectsScreen.jsx` (alterar): Entregar registro e agentes lidos ao contexto da view
- `frontend/src/layouts/v3/modules/chat/ChatScreen.jsx` (alterar): Semear registro e agentes, copiar e limpar filtros na chegada, preservar títulos e rolagem, foco, anúncio e `replace` na troca pela lista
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
- `frontend/src/layouts/v3/fixedPositioningInvariantV3.test.js` (alterar): Listar `chatOpenTransition.js` e `chatOpenTransition.css` em `V3_CHAIN_SOURCES`
- `frontend/src/layouts/v3/fixedPositioningInvariantChat.test.js` (alterar): Listar `panelSeed.js` em `CHAT_CHAIN_SOURCES` (obrigatório: a guarda varre as pastas do chat)
- `frontend/src/layouts/v3/AppV3.chatOrigin.test.jsx` (alterar): Depende da dobra de pastas na chegada, que muda por decisão
- `frontend/src/layouts/v3/AppV3.chatBackArrow.test.jsx` (alterar): O caso de troca de chat depende da dobra na chegada
- `frontend/src/layouts/v3/modules/chat/ChatScreen.chatPanel.test.jsx` (alterar): Depende da dobra na chegada
- `frontend/src/layouts/v3/modules/chat/ChatScreen.workspaceColumn.test.jsx` (alterar): Depende da dobra na chegada
- `frontend/src/layouts/v3/modules/chat/ChatScreen.workspaceColumn.qa.test.jsx` (alterar): Depende da dobra na chegada

## Tarefas

### Fase 0: base e prova

- **T0** (P): Partir da `main` em `18026b0` ou posterior e reconferir símbolos e medidas. O assistente flutuante e o `StatusAnnouncer` já estão na base. A branch `feat/chat-fast-reopen-card-423` está fora da `main`, sem PR, em conflito com ela em `ChatScreen.jsx`, e não bloqueia o início (C16).
- **T1** (M): Prova que decide se o trabalho segue, em branch descartável, com versão mínima do helper e do CSS da transição. Usar `build:v3` e a instância de teste; abrir um chat e um terminal, com a maior lista real, no desktop e no tablet do dono, em pé e deitado; comparar `--v3-dur-base` (220ms) com `--v3-dur-slow` (360ms); resolver a saída sobre o menu lateral e a entrada no celular. Passa se: não há quadro em branco nem texto esticado; a lista não cobre o menu lateral; o terminal ocupa a coluna sem corte; o primeiro toque após o fim responde; não trava de forma visível em 3 de 5 tentativas; o robô no lugar padrão, um balão aberto e um aviso aberto não piscam, não somem nem ficam cobertos. Diferença de conteúdo da lista não reprova. Se falhar após uma correção, parar e reportar, sem trocar de abordagem por conta própria. Incluir no roteiro uma abertura pelo assistente a partir de Projetos. A versão mínima já inclui os nomes próprios do robô, da janela do assistente e dos avisos (C20) e a troca sem animação em "Gerenciar pastas" (C26). Depende de T0.

### Fase 1: lista estável na chegada

- **T4** (M): Guardar no contexto da view (não em variável de módulo) o último registro e a última lista de agentes lidos por Projetos e semear o chat com eles. `useWorkspaceRegistry` ganha `initialIndex` opcional; o chat continua lendo de novo uma vez; `useProjectsOverview` passa a devolver os agentes. Depende de T1.
- **T5** (M): Cópia de ida. Na primeira `ChatView` de uma visita vinda de Projetos, copiar para a chave `panel:`, em `useLayoutEffect` e no lugar da dobra da chegada, `q` (como `query`), `state`, `recent` e `collapsed` (de `columnKeyForScope(escopo)`). Não copiar nem apagar "Pasta" e "Só quem espera você". Outras origens mantêm a dobra de hoje; a escolha feita no painel continua com `markPickedInPanel`. Revisar os testes que dependiam da dobra na chegada, inclusive `ChatScreen.workspaceColumn*`. A cópia é feita uma vez por visita: guardar o marcador em `ChatScreen`, que não remonta entre chats (`backTo` não serve para detectar a visita) (C18). Em chegada de outra origem, se a chave `panel:` ainda tiver filtros copiados que a pessoa não alterou no painel, limpar `query`, `state` e `recent` e aplicar a dobra de hoje (C19). Testes: Projetos com busca, chat, Dashboard e chat do mesmo projeto chega sem a busca; aviso dentro de um chat não refaz a cópia. Listar `panelSeed.js` em `CHAT_CHAIN_SOURCES` na mesma tarefa. Depende de T4.
- **T6** (P): Títulos de chat sem nome: manter acima de `ChatView` o que `useFirstMessages` já leu, para não piscar a cada troca, com o limite de 20 consultas mantido. Depende de T1.
- **T7** (P): Preservar a rolagem da lista ao trocar de chat (hoje ela remonta), com `columnState.scrollTop` na chave `panel:`. Depende de T5.

### Fase 2: transição de abertura

- **T2** (M): Helper da transição: detecção de suporte, movimento reduzido, medição recortada, `flushSync` no callback, modos `inline`, `exit` e `phone`, temporizador com `skipTransition()`, tratamento de `ready` rejeitado e limpeza. Sem suporte, chama a navegação de forma síncrona. Na limpeza, remover do `<html>` só as variáveis e marcações próprias, uma a uma, sem apagar o atributo `style`, onde o assistente guarda `--v3-toast-lift` e `--v3-toast-room` (C25). Depende de T1.
- **T3** (M): CSS da transição nos modos `inline`, `exit` e `phone`, só com tokens existentes: `@keyframes` no grupo `v3-chat-list` (posição, largura e altura, com `overflow: clip` e fundo de superfície), imagens antiga e nova sem distorção (`width/height: auto`, `max-width: none`, `mix-blend-mode: normal`), com duração própria e a antiga deslocada por `top: var(--vt-shift)`. Seguir o esqueleto da seção 3 de `planejamento/07-arbitro.md`. Depende de T2.
- **T8** (M): Ligar no `navigate` do shell, dentro de `runGuarded`. Decide o par de rotas (`workspace` para `chat`), não quem clicou: linha, menu, "Abrir sessão" da faixa, chat novo, assistente, "Ver" do visualizador e notificação da aba, quando a pessoa está em Projetos (C21). Sem linha de origem, usar um terço do topo. Trocar na hora se não houver `.v3-ws-chats .v3-folders__sheet` ou se a área recortada for zero. Trocar na hora também quando a abertura vier de dentro de "Gerenciar pastas" (C26): a lista continua montada atrás do diálogo, então a presença dela não basta. Detectar esse diálogo especificamente (`.v3-manage`), não qualquer diálogo, porque no chat novo o diálogo ainda está no DOM quando `openChat` é chamado. Ler a rota atual por `ref` e manter `navigate` com identidade estável (C22). `data-v3-route` passa a `useLayoutEffect`. Conferir chat novo e fechamento de diálogos, porque com suporte a navegação deixa de ser síncrona ao clique. Testes: assistente em Projetos abre com transição e no Dashboard sem; "Gerenciar pastas" sem; chat novo com. Depende de T2, T3, T5.
- **T9** (M): Linha clicada na mesma altura no painel (sem linha de origem, a um terço do topo). Mover o foco para o título do chat dentro do callback da transição, com `preventScroll` (o terminal mantém o dele). Quando o foco for ao título, não anunciar "Conversa aberta"; anunciar "Conversa aberta: {título}" por `useAnnounce` só quando o foco não for ao título (terminal). Não criar outra região `role="status"` (C23). Depende de T8.
- **T10** (P): Obrigatória. Dar nomes próprios, só durante a transição, a `.v3-assistant__robot`, `.v3-assistant__window` e `.v3-toast-region`, cada um se existir, para ficarem acima da lista. Não nomear o invólucro `.v3-assistant`, que não tem caixa própria. Conferir na prova (C20). Depende de T8.
- **T11** (P): Guardas: listar `chatOpenTransition.js` e `chatOpenTransition.css` à mão em `V3_CHAIN_SOURCES` (a guarda não descobre CSS importado pelo helper), confirmar `panelSeed.js` em `CHAT_CHAIN_SOURCES` e criar a guarda que varre `@keyframes` e só aceita `transform` nos usados por `::view-transition-*`. Depende de T3.

### Fase 3: histórico e notificação

- **T12** (P): Escolher outro chat na lista, na gaveta ou na vista de lista do celular usa `replace` quando `backTo` existir (qualquer tela de origem). Com `backTo` nulo (push, link, recarga), manter `push`, para o voltar não sair da app. Aviso, notificação e chat novo continuam com `push`. Não usar `history.back()` nem fabricar entradas no histórico. O `AppV3` passa `replace` como prop opcional; sem ela, vale `openChat`, como hoje (C17). Testes: Projetos, A, lista B, voltar leva a Projetos; Dashboard, A, lista B, voltar leva ao Dashboard; push, A, lista B, voltar leva a A. Depende de T0.
- **T13** (P): `onclick` na notificação da aba: foca a janela, fecha o aviso e abre a chave se for chat, chat oculto ou terminal conhecido; o resto vai a Projetos. Navegar com `navigate(chatPath(key))` (de `sessions/chatPath.js`), não com `openChat`, que grava `focusedKey` antes da pergunta "Sair sem salvar?"; consultar chats e terminais por `ref` no momento do clique (C24). `notify()` pode devolver `null`. A etiqueta da notificação já é a chave da sessão. Não tocar em `sw.js` nem em `notifier.js`. Testar também "ficar" no editor de automação com alterações.
- **T14** (P): Conferência manual do push com a app aberta e fechada, e da V2 com `/?session=`. Depende de T0.

## Critérios de aceitação

- **CA01**: Em telas de 1280px ou mais, a caixa da lista se move e estreita até 272px, com o conteúdo esmaecendo para o painel do chat. Sem quadro em branco, texto esticado ou sobreposição no menu lateral, no assistente flutuante e nos avisos. Nada muda depois do fim, salvo título de chat sem nome lido pela primeira vez.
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
- **CA16**: Depois de trocar de chat pela lista, o voltar leva à tela de onde a conversa foi aberta, sem passar pelo chat anterior: abrir A a partir de Projetos, trocar para B pela lista e voltar leva a Projetos; vindo do Dashboard, o mesmo caminho volta ao Dashboard. Se no meio houve uma abertura por aviso, notificação, assistente ou chat novo, o voltar passa pelo chat anterior a ela. Sem tela anterior conhecida (link, push, recarga), volta ao chat anterior, como hoje.
- **CA17**: Durante a abertura, o robô e a janela do assistente e os avisos continuam visíveis acima da lista, sem piscar.

## Fora de escopo

- Movimento inverso ao fechar o chat, restauração da rolagem de Projetos e foco na linha de origem (segunda entrega; antes dela é preciso guardar a lista lida, senão a volta mostraria o carregamento)
- Unificar as duas listas (a mesma lista nas duas telas)
- Terminais no painel ao lado do chat: continuam só em Projetos, e um terminal aberto não aparece marcado no painel
- Criar os filtros "Pasta" e "Só quem espera você" no painel do chat
- Lista e conversa lado a lado no tablet
- Animar aberturas que não partem da tela de Projetos (Dashboard, Automações, Artefatos, link, push, recarga)
- Qualquer mudança visível na V2, no backend, no conteúdo das notificações, em `sw.js` ou em `notifier.js`
- Redesenhar a tela de chat, o cabeçalho de Projetos ou o conteúdo das linhas

## Contingências pré-autorizadas

- **C2**: quando a prova no aparelho falhar em algum critério (diferença no conteúdo da lista não conta) Então fazer uma correção e repetir a prova Parar e reportar se: falhar de novo: parar e reportar, sem trocar de abordagem por conta própria
- **C3**: quando o navegador não tiver suporte à transição ou a pessoa usar redução de movimento Então trocar de tela na hora, com o mesmo resultado final, sem criar uma animação reserva
- **C4**: quando a lista de pastas ainda não tiver sido lida ao abrir o chat (por exemplo, por link ou push) Então abrir sem animação, como hoje
- **C5**: quando um chat for aberto a partir de Projetos Então o painel ao lado do chat recebe, na chegada, a busca, os chips e as pastas recolhidas de Projetos; os filtros "Pasta" e "Só quem espera você" não são copiados nem apagados; vindo de outra tela, as pastas chegam como hoje
- **C6**: quando um chat for trocado pela lista ao lado Então a troca substitui o chat anterior no histórico, e o voltar leva à tela de origem (ver C17); aviso, notificação e chat novo continuam entrando no histórico; o botão "‹" fica como hoje
- **C7**: quando durante o movimento houver redimensionamento, rotação, voltar ou nova abertura, ou o movimento não terminar no tempo previsto Então encerrar o movimento na hora e mostrar a tela nova; há um limite de tempo (duração mais 200ms) e a limpeza sempre roda Parar e reportar se: a tela final ficar incorreta
- **C8**: quando na prova, a abertura com a maior lista real travar de forma visível em 3 de 5 tentativas Então fazer uma correção e repetir; não resolver desligando a animação em uma faixa de largura de tela Parar e reportar se: continuar travando: parar e reportar
- **C10**: quando a notificação da aba aberta for clicada Então trazer a janela para a frente, fechar o aviso e abrir o chat ou terminal conhecido; o que não for conhecido vai para Projetos; o push de terminal continua indo para Projetos Parar e reportar se: for preciso mexer no service worker (`sw.js`) ou no `notifier.js`
- **C11**: quando o chat for fechado Então manter o foco no título de Projetos, como hoje, sem movimento de volta
- **C13**: quando falhar um teste existente de voltar, histórico, link de push, memória dos módulos, assistente, Dashboard, atenção, sessões, lista de chats ou tela de Projetos (os nomes estão na estratégia de testes) Então tratar como regressão e corrigir o código Parar e reportar se: o teste só passar mudando o resultado que ele espera
- **C14**: quando na saída do tablet, a lista passar por cima do menu lateral Então fazer a lista encolher até sumir na borda da área de conteúdo; se não resolver, manter o menu lateral por cima durante o movimento Parar e reportar se: a sobreposição continuar após a correção: parar e reportar
- **C15**: quando o movimento parecer distorcido (texto esticado, lista sobre outras partes) ou ficar preso sem terminar Então revisar as medidas e os tempos da animação conforme a arbitragem técnica (seção 3), sem animar as imagens por script Parar e reportar se: continuar após a correção na prova: parar e reportar
- **C16**: quando a base de trabalho já contiver a `main` em `18026b0` Então começar pela prova, sem esperar a branch `feat/chat-fast-reopen-card-423`; se ela entrar no meio, atualizar o trabalho e reconferir a tela de chat; se continuar fora na hora de abrir a PR, avisar a colisão nela Parar e reportar se: essa branch passar a mexer na lista, na chegada, nos filtros ou na navegação, ou o conflito exigir escolher entre os dois comportamentos
- **C17**: quando um chat for escolhido na lista ao lado, na gaveta ou na lista do celular Então se a conversa foi aberta de uma tela da app (Projetos, Dashboard ou outra), o voltar leva a essa tela; se veio de link, push ou recarga, o voltar continua como hoje, para não sair da app; não simular o botão voltar nem criar entradas artificiais no histórico
- **C18**: quando outro chat for aberto de dentro de um chat (por exemplo, por um aviso) Então não copiar de novo os filtros de Projetos; as pastas chegam como hoje
- **C19**: quando um chat for aberto de outra tela e o painel ainda estiver com filtros copiados de Projetos que a pessoa não mudou Então limpar essa busca e esses chips e mostrar as pastas como hoje; o que foi digitado no próprio painel fica
- **C20**: quando a abertura tiver animação Então manter o robô e a janela do assistente e os avisos acima da lista durante o movimento Parar e reportar se: o robô piscar ou sumir mesmo após uma correção
- **C21**: quando um chat for aberto, estando em Projetos, por outro caminho (assistente, "Ver" do visualizador, notificação da aba) Então animar do mesmo jeito que o clique na linha; se não houver lista visível (carregando, sem chats, filtro vazio, lista rolada para fora), trocar na hora
- **C22**: quando uma notificação criada em Projetos for clicada depois, com a pessoa em outra tela Então decidir a animação pela tela em que a pessoa está no momento do clique, não pela tela de quando o aviso foi criado
- **C23**: quando o chat abrir com a transição Então levar o foco ao título do chat antes de o assistente agir; o leitor de tela lê o título, e a frase "Conversa aberta" só é falada quando o foco não vai ao título (caso do terminal)
- **C24**: quando a notificação da aba for clicada com alterações não salvas no editor de automação Então fazer a pergunta "Sair sem salvar?"; se a pessoa ficar, o chat não passa a contar como visto e continua avisando
- **C25**: quando a transição terminar, com sucesso ou não Então remover só o que a própria transição colocou na página, sem apagar os ajustes de posição que o assistente guarda ali
- **C26**: quando a sessão for aberta de dentro de "Gerenciar pastas", sem a lista visível na tela Então trocar de tela na hora, sem animação

## Suposições adotadas

- As quatro dúvidas foram decididas pelo dono em 2026-12-28 (`planejamento/00-decisoes.md`).
- A decisão sobre o voltar foi respondida para chats abertos de Projetos. Vindo de outra tela, o voltar vai para essa tela; voltar ao chat anterior depois de um aviso é o esperado.
- Sem tela anterior conhecida, é melhor voltar ao chat anterior, como hoje, do que sair da app.
- Abrir pelo assistente, pelo visualizador ou pela notificação da aba estando em Projetos anima, porque a origem e o destino são os mesmos do clique na linha.
- O protótipo anexado ao card mostra a caixa da lista encolhendo com o conteúdo trocando por esmaecimento. Ele também mostra o movimento de volta, que ficou para uma segunda entrega; as medidas e tempos finais valem os deste documento.
- O resultado esperado pelo dono para as notificações é que o clique abra o chat; incluir a notificação da aba aberta é interpretação.
- Push com a app aberta continua recarregando a página, sem animação.
- Só a V3 usa a transição; não foi encontrado invólucro nativo (o uso é navegador ou PWA).
- Os tamanhos das tarefas são estimativa por leitura do código.
- A T4 mantém o registro lido por Projetos como fonte; unificar com as leituras do `AttentionProvider` fica para outro card.

## Riscos

- Safari/iPad, Firefox, Android, a app real e o desempenho no tablet não foram testados; a prova foi em página sintética no Chromium do desktop. Mitigação: Fazer a prova (T1) no aparelho do dono antes das demais tarefas; ela depende de o dono disponibilizar o tablet.
- O conteúdo da lista pular logo após o movimento (registro, agentes ou títulos ainda carregando). Mitigação: Entregar a fase da lista estável antes da transição; CA01 cobre.
- O dono esperar cada chat encolhendo. Mitigação: A decisão registrada é a caixa encolher e o conteúdo esmaecer; mostrar o resultado da prova antes de seguir.
- Na saída do tablet, a lista passou por cima do menu lateral no teste; ainda sem solução provada. Mitigação: Resolver na prova: reduzir a largura do grupo até 0 com a imagem antiga presa à direita, ou nomear o menu lateral e pôr o grupo dele acima.
- No celular, a conversa entrando pela direita não foi testada. Mitigação: Resolver na prova, com nome próprio em `.v3-chat-panel`.
- Com 220ms e a curva atual a caixa já está em 428px aos 70ms; o dono pode perceber como troca seca. Mitigação: Comparar 220 e 360ms na prova.
- A branch `feat/chat-fast-reopen-card-423` (sem PR) colide com este trabalho em `ChatScreen.jsx`. Mitigação: C16: não esperar por ela; reconferir `ChatScreen.jsx` se entrar e avisar a colisão na PR se continuar fora.
- O assistente e os avisos (posição fixa) tendem a ficar cobertos pela lista animada (inferência pela especificação, não testada). Mitigação: T10 obrigatória; conferir na prova.
- Os cliques ficam bloqueados durante toda a transição (`pointer-events: none` não resolveu no teste). Mitigação: Temporizador com `skipTransition()` e CA15.
- Com suporte à transição, a navegação deixa de ser síncrona ao clique. Mitigação: Conferir chat novo e fechamento de diálogos na T8.
- Pelo que o planejamento sabe da plataforma (não verificado no aparelho), a notificação criada pela página não funciona no Chrome Android nem no Safari do iOS; no tablet, abrir pela notificação dependeria do push. Mitigação: Conferir a notificação da aba no desktop e o push no tablet (T14).
- Com push assinado, a notificação da aba e o push usam a mesma etiqueta e o teste pode dar falso positivo. Mitigação: Testar o clique na notificação da aba em aparelho sem push assinado.
- `npm run build` grava `frontend/dist`, que a produção serve ao vivo. Mitigação: Usar somente `npm run build:v3`.
- O robô, nomeado em separado, pode saltar se a posição mudar entre as duas imagens, ou o balão surgir no meio. Mitigação: Conferir na prova (C20).
- O dono abrir um chat pelo assistente, voltar e cair no chat anterior, estranhando a decisão do voltar. Mitigação: CA16 explicita o caso; citar na entrega.

## Estratégia de testes

- `chatOpenTransition.test.js`: sem suporte navega na hora; movimento reduzido não chama a API; a navegação ocorre dentro do callback; `ready` rejeitado não impede a troca; a limpeza sempre roda; o temporizador chama `skipTransition`; modos corretos.
- `chatOpenTransition.css.test.js`: `transform` só em `@keyframes` usados por `::view-transition-*`.
- `panelSeed.test.js`: `q` vira `query`; "Pasta" não vai; escopos todos, um projeto e "Sem projeto".
- `AppV3.chatOpen.test.jsx`, com `document.startViewTransition` falso: abre com transição só a partir de Projetos (chat para chat, link, push e Dashboard não); assistente em Projetos com transição e no Dashboard sem; "Gerenciar pastas" e lista sem caixa visível sem transição; chat novo com; o painel já tem filtros e pastas no primeiro quadro; Projetos intacto na volta; A para B e voltar leva a Projetos (e ao Dashboard quando veio de lá; com push, volta a A).
- Casos novos em `ProjectsSessionsProvider.notifications.test.jsx` e em `useWorkspaceRegistry.test.jsx` (`initialIndex`).
- Devem passar sem edição: `AppV3.{backRestore,chatBack,chatBackCleanup,chatBackArrow.qa,pushLink*,moduleMemory*,assistant*,assistantOff*,attention,dashboard,railBadges}`, `ChatScreen.{backNavigation,agentsFailure,subagents*}` (uma leitura do registro em `backNavigation`), `ChatList*`, `ProjectsScreen*`, `sessions/AttentionProvider`, `sessions/ProjectsSessionsProvider{,.hidden,.heldAttention}` e `shellQa`.
- Manual (o jsdom não verifica nada visual): 390, 768, 1024, 1280 e 1440px; tablet em pé e deitado; terminal; rascunho; painel oculto; visualizador ancorado; robô, balão e aviso abertos; girar no meio; notificação da aba em aparelho sem push assinado.
- Rodar uma suíte completa por vez. Comandos a partir de `frontend/`.

## Verificação

- `npm test -- src/layouts/v3 src/hooks`
- `npm test`
- `npm run build:v3`
