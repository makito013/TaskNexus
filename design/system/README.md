# Hub

Um app só para gerenciar a vida, com uma equipe de agentes que tem rosto. Cada módulo (Início, Tarefas, Finanças, Projetos e agentes, Navegador) tem um agente especializado e um pet que o representa. Os pets moram na **ilha**, no topo de toda tela, e são a forma de falar com o app: por voz, por texto ou tocando neles.

Este sistema foi extraído do canvas de design do Hub (desktop, tablet, mobile, modo flutuante, tema claro e escuro). Os valores aqui são os que estão nas telas; quando mudar uma tela, mude o token, não o contrário.

## Princípios

1. **A equipe tem rosto.** Nunca "a IA": é o Bit, o Tiq, o Fin, o Kan ou o Navi. Cada pet fala na primeira pessoa, em frases curtas, e assina o que faz ("criada pelo Fin a pedido seu").
2. **Repasse, não conversa.** Agentes não trocam texto livre entre si. Um pede ao outro uma ação tipada (`criar_tarefa { … }`), o pedido aparece para a pessoa na ilha, e tem no máximo um salto.
3. **Um objeto, três lugares.** Uma aprovação pendente é o mesmo objeto no card da conversa, na fila "Esperando você" e no balão do pet na ilha ou no flutuante. Resolver em um fecha nos três.
4. **Claro por padrão, escuro por token.** Os dois temas usam os mesmos tokens; nada é pintado com valor fixo fora deles. A exceção deliberada é a ilha, escura nos dois temas, para os pets saltarem.
5. **Toque primeiro.** Todo controle tem pelo menos `control` (44px) de altura, mesmo no desktop. No celular, o microfone pesa mais que o teclado.

## Cor

- **Chão e superfícies.** `ground` com a textura de pontos `ground-dot` (radial-gradient de 1px a cada 22px); cards em `surface`; blocos internos em `surface-2`; bordas `line`, e `line-strong` em botões secundários e bordas tracejadas de "adicionar".
- **Texto.** `ink` para o principal, `ink-muted` para o secundário (4,5:1 sobre `surface` nos dois temas). `ink-faint` é só decorativo: barras vazias, setas desabilitadas, o × de fechar.
- **Ação neutra.** `action`/`action-ink` é o botão primário do app (Permitir, Abrir sessão), o balão da pessoa e o botão de voz. Inverte no escuro.
- **Cada módulo tem uma cor, que é a cor do pet.** `bit` ciano, `tiq` índigo, `fin` âmbar, `kan` violeta, `navi` verde. A cor do módulo aparece no ponto ao lado do nome do widget, no corpo do pet, nos botões primários do módulo e, em `-tint`/`-ink`, em chips, balões e seleção. Texto sobre um botão colorido usa `bit-on`, `fin-on`, `navi-on` (escuros) ou `island-ink` (Tiq e Kan, cores escuras o bastante).
- **Âmbar é atenção.** `fin` dobra como sinal: ponto no pet que tem algo a dizer, anel de alerta, selo "sua vez", card de aprovação em `fin-tint` com borda `fin-line`.
- **Estados.** Rodando = `kan`; concluído = `navi`; precisa de você = `fin`; parado = `ink-faint`. `ok-tint`/`ok-ink` e `danger-tint`/`danger-ink` são para diff (+/−), "aceito" e prazos vencidos.
- **Prioridade** com três barrinhas: `prio-high`, `prio-mid`, `prio-low` (vazias em `ink-faint`).
- **Clientes** têm um ponto fixo: `client-podesubir`, `client-rd`, `client-pessoal`, `client-recycle`. A cor nunca muda com o tema.

Pares que não passam 4,5:1 e por isso só valem como decoração: `ink-faint` sobre qualquer superfície; `fin` como texto sobre `surface`. Texto âmbar usa sempre `fin-ink`.

## Tipografia

Três famílias hospedadas (Google Fonts), nenhuma instalada:

- **Bricolage Grotesque** (`display`), 700, para títulos: a saudação (`title-xl`), nomes de módulo (`title-lg`), diálogos (`title-md`).
- **IBM Plex Sans** (`sans`), 400–600, para todo o texto corrido e os controles.
- **IBM Plex Mono** (`mono`), 500, para o que é dado: dinheiro (`num-xl`, `num`), horas, ids de card, branches, caminhos, contadores e o `eyebrow`, o rótulo em caixa alta com `letter-spacing` 0,08em acima de títulos e grupos.

Regra prática: se um valor pode ser copiado, comparado ou somado, é mono.

## Espaço, raio e sombra

Escala de 4px (`space-1` a `space-8`). Cards usam `space-5` de padding e `radius-xl`; painéis grandes `radius-2xl`; botões e campos `radius-lg`; chips pequenos `radius-sm`; tudo que é redondo `radius-pill`. A ilha tem `radius-island` só nos cantos de baixo (ela nasce da borda de cima da tela); no celular vira uma pílula solta com o mesmo raio.

Sombras só em três coisas: a ilha (`shadow-island`), o que flutua sobre o conteúdo (`shadow-float`: campo de comando, FAB) e diálogos e folhas (`shadow-dialog`). Cards usam borda, não sombra.

## A ilha

A casa da equipe. Presa ao topo, centralizada, fundo `island`, `radius-island` embaixo e `shadow-island`. Dentro, da esquerda para a direita: o pet do módulo aberto em `pet-front` (60px), falando; o nome dele em `eyebrow` na cor `-ink` do módulo e a frase em `body`; botões de ação (o primário na cor do módulo); uma divisória `island-divider`; os colegas em `pet-side` (40px), com ponto `fin` quando têm algo a dizer; e o botão de voz em `island-surface`.

Um repasse entre agentes aparece como um balão secundário dentro da ilha (`island-surface`): o pet pequeno de quem recebeu + "Tiq · lembrete criado para amanhã, 9h".

No modo flutuante a mesma ilha vira uma janela sobre os outros programas, com três estados: mínimo (só o pet de plantão), notificação (o pet pula e a frase aparece com dois botões) e expandido (um mini Hub de 400px). No celular, a ilha é a pílula do topo e os pets viram a barra de abas.

## Os pets

Mesma construção para os cinco: corpo na cor do módulo, visor `pet-visor` (retângulo 24×11, raio 5,5, em y = 20 de um viewBox 48×48), LED `pet-led` que faz a expressão, e um adereço no topo. O que muda é a silhueta:

| Pet | Módulo | Silhueta | Adereço | Personalidade (base do prompt) |
| --- | --- | --- | --- | --- |
| Bit | Início | cúpula | antena com ponta | Recepcionista: resume o dia, encaminha, chama o colega certo. |
| Tiq | Tarefas | quadrado arredondado | clipe de prancheta | Organizado e direto: cria, prioriza, cobra prazos. |
| Fin | Finanças | moeda | ranhura | Calmo e cauteloso: fala de dinheiro sem drama, pede aprovação. |
| Kan | Projetos e agentes | retângulo largo | três colunas | Coordenador: boards, despacho de agentes, aprovações. |
| Navi | Navegador | cúpula | antena com anel | Curioso: pesquisa, lê páginas inteiras, resume com links. |

Seis estados, todos no LED e no corpo, nunca em partes novas: **ocioso** (barra 12×3, respira a cada `pet-bob`, pisca a cada `pet-blink`), **ouvindo** (três barras de áudio), **falando** (arco de sorriso pulsando em `pet-talk`), **pensando** (ponto que varre o visor, cabeça inclina ±5°), **alerta** (duas barras verticais, pulo de 6px, anel `fin` expandindo) e **dormindo** (linha fina, bob lento, dois pontos subindo). Com `prefers-reduced-motion`, tudo vira estático e só a forma do LED troca.

Os pets são desenhados em SVG inline, com `<animate>`/`<animateTransform>` (SMIL), sem imagens. O arquivo-fonte de cada silhueta está no canvas (artboard "Pets").

## Ícones

Traço, viewBox 24, `stroke-width` 1.75, cantos e pontas arredondados, `currentColor`. Tamanhos 16 (dentro de chips), 18 (botões de 40–44) e 20–22 (trilha, barra de abas). Ícones nunca substituem um pet: o pet é o ícone do módulo.

## Componentes recorrentes

- **Widget**: card `surface` com título em `body-sm` 600, o ponto do módulo e "· Nome do pet" em `ink-muted`; o pet assina o widget.
- **Card de aprovação**: `fin-tint` + `fin-line`; linha "Quem quer `comando`"; texto; botões Permitir (`action`), Negar (secundário), Ver diff (texto `fin-ink`).
- **Chips**: 28–36px, `radius-pill`; neutros em `surface-2` ou borda `line`; de estado na `-tint` do módulo com ponto da cor.
- **Abas de seção**: grupo em `surface` com borda `line`, aba ativa em `surface-2` e `ink`; de painel: sublinhado de 2px na cor do módulo.
- **Barras de progresso**: 6–10px, `radius-pill`, trilho `surface-2` (ou `line` no escuro), preenchimento na cor do módulo.

Os previews deste sistema mostram cada um nos dois temas.

## Voz e tom

Português do Brasil, frases curtas, sem jargão de IA. O pet diz o que fez e o que precisa: "Pedi ao Tiq um lembrete pra você." Pergunta uma coisa por vez. Ação com risco é sempre uma pergunta, nunca um aviso depois do fato. Botões em verbo: Permitir, Negar, Revisar, Começar, Deixa assim.

## Acessibilidade

Alvos de toque de 44px; texto 4,5:1 nos dois temas (os pares que falham estão listados em Cor e são decorativos); estado nunca só por cor (sempre ponto + texto, ou ponto + posição); `aria-current` nas navegações; os pets têm `role="img"` com nome e estado ("Fin em alerta"); controles de voz têm texto alternativo.
