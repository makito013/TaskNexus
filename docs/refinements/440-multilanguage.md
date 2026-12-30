# Card 440: Versão multilíngue

A interface atual (V3) passa a sair em 7 idiomas, escolhidos em Configurações > Geral: português do Brasil, português de Portugal, inglês, espanhol, francês, italiano e chinês simplificado. Os textos saem do código e vão para catálogos por idioma; o servidor manda um código junto da mensagem, e a tela traduz. Antes da tradução, Configurações ganha a ativação das notificações com o app fechado (push). Os idiomas novos ficam ocultos até tudo estar traduzido; depois, quem nunca escolheu idioma vê o do navegador.

Status: **refinado, pronto para desenvolvimento, nada implementado** (2026-12-30). As quatro perguntas bloqueantes foram respondidas em 2026-12-29. Resta uma pendência que não impede o começo (pergunta 5).

## Dois efeitos para ter em mente

- **A tela de quem já usa pode mudar de idioma na liberação.** Quem nunca escolheu idioma passa a ver o do navegador, que pode não ser português. É consequência da resposta 1.
- **O pedido de permissão no primeiro toque continua.** A V3 já pede permissão de notificação no primeiro toque em qualquer lugar, e isso fica, além do novo botão em Configurações. O debate técnico recomendou pedir só em Configurações, para evitar recusas por reflexo, que o app não consegue desfazer. O custo seria quem nunca abrir Configurações não receber o pedido nem o aviso da aba. O dono pode mudar essa escolha.

## Perguntas e respostas

### 1. Quando alguém abre o TaskNexus em um aparelho que ainda não escolheu idioma, em qual idioma a tela deve aparecer?

- A) Sempre em português do Brasil. Nada muda para quem já usa; quem quiser outro idioma escolhe em Configurações.
- B) No idioma do navegador, se for um dos 7; se não for, em inglês. Quem já usa o app e nunca escolheu idioma pode ver a tela mudar sozinha quando os idiomas forem liberados, e a primeira abertura espera o idioma carregar.

**Resposta do dono (2026-12-29):** "B, se nunca abriu abre com o valro default do aparelho / navegador, se não tiver na lista abre como default ingles podendo mudar (futuramente no instalador vai serp ossivel selecionar o language padrão)"

Escolher o idioma no instalador é futuro e fica fora deste card.

### 2. O idioma escolhido deve valer só no aparelho em que você escolheu ou em todos ao mesmo tempo?

- A) Só naquele aparelho, como já acontece com o tema. O celular pode ficar em inglês e o tablet em português, e cada um recebe notificações no seu idioma.
- B) Em todos: trocar em um muda nos outros quando forem recarregados. As notificações saem no mesmo idioma em todos, e a escolha passa a ser guardada no servidor.

**Resposta do dono (2026-12-29):** A.

### 3. A interface antiga (V2) também deve ser traduzida?

Nenhum botão leva mais a ela: hoje ela só aparece se a interface atual falhar ao carregar ou em uma aba antiga que já estava nela.

- A) Não. Ela continua em português do Brasil, como tela de emergência. Quem usa outro idioma e cair nela verá português até a interface atual voltar.
- B) Sim. Ela ganha os 7 idiomas e um seletor próprio. É uma fase a mais, de 5 a 7 entregas, e a liberação demora mais.

**Resposta do dono (2026-12-29):** A.

### 4. Este trabalho deve também permitir ativar o push pela interface atual?

As notificações que chegam com o app fechado (push) hoje só podem ser ativadas pela interface antiga, que não tem mais botão de acesso.

- A) Não, fica para um card separado.
- B) Sim, entra neste card, em Configurações.

**Resposta do dono (2026-12-29):** "B) mas coloque no menu de ajustes para permitir notificação (caso não tenha ainda) se ativado ativa notificação push"

Virou a Fase 0, que sai antes da tradução.

### 5. Pendente, não bloqueante: você tem um Android e um iPhone ou iPad para testar as notificações antes de liberar os idiomas?

- A) Testar nos aparelhos disponíveis, liberar os idiomas e deixar registrado o tipo que não foi testado.
- B) Só liberar depois de testar nos dois tipos.

**Sem resposta.** O plano segue a opção A, recomendada: se o aparelho não souber o idioma, a notificação continua chegando em português. A resposta só é necessária antes do teste em aparelho (T6.2).

No iPhone e no iPad, antes da liberação só dá para testar a ativação e a entrega em português, porque o app instalado não tem barra de endereço para ligar a prévia. O texto traduzido é conferido logo depois de liberar.

### 6. O que entra primeiro: a reabertura rápida dos chats (card 423) ou a tradução do chat?

- A) A reabertura rápida primeiro.
- B) A tradução do chat já, e a reabertura rápida resolve os conflitos depois.

**Resposta do dono (2026-12-29):** A. Já cumprida: o card 423 foi integrado (PR #102), e nenhuma tarefa espera outro card.

## O quê

- Bloco "Neste aparelho" em Configurações > Notificações: pede a permissão, se ainda não houver, e ativa ou desativa o push. Quando não dá para ativar, mostra a orientação.
- Com a aba aberta e o push ativo, sai uma só notificação, e o clique abre a conversa sem recarregar a página.
- Seletor em Configurações > Geral com exatamente 7 idiomas, cada um escrito no próprio idioma. É uma lista de botões: Tab percorre, e Enter, Espaço ou toque troca na hora.
- Em aparelho sem idioma escolhido, a interface abre no idioma do navegador; se nenhum estiver entre os 7, em inglês. Só depois da liberação.
- Todos os textos da V3 seguem o idioma: telas, diálogos, avisos, estados vazios, título da aba, dicas, campos, textos para leitor de tela e anúncios de arrastar e soltar.
- Datas, horas, números, plurais, ordenação, busca e o `lang` da página seguem o idioma. Em pt-BR a saída atual é conservada.
- Erros, avisos e catálogos do servidor aparecem no idioma escolhido, sem mudar o que os agentes recebem.
- Notificações saem no idioma do aparelho, com o mesmo texto na aba aberta e no push.
- Texto sem tradução cai em um idioma de reserva; nunca aparece chave crua ou vazio.
- Enter durante a composição de caracteres chineses não envia nem salva.

## Por quê

Hoje o TaskNexus só pode ser usado por quem lê português, porque os textos estão fixos no código da tela e do servidor. Quem usa em português do Brasil não deve perceber mudança nos textos. A ativação do push entra junto porque hoje um aparelho novo não consegue ativá-lo.

## Arquitetura decidida

### Idiomas

- **Biblioteca:** `i18next` e `react-i18next` (cerca de 24 KB gzip), sempre atrás de `frontend/src/i18n`, que não importa nada do resto do app.
- **Catálogos:** um arquivo por idioma e área, com chaves em inglês e frase inteira por chave. Glossário fixa os termos: a V3 chama `workspace` de "Projeto" e `project` de "Pasta".
- **Carga:** o pt-BR vai embutido e é síncrono, o que mantém válidos os testes atuais. Os outros são um arquivo cada, baixado só por quem usa.
- **Reserva:** português de Portugal cai em pt-BR; espanhol, italiano, francês e chinês caem em inglês; inglês cai em pt-BR. A lacuna é preenchida no build.
- **Idioma em uso:** o escolhido; sem escolha, o detectado; sem correspondência, inglês. O detectado não é gravado, então o app continua sabendo quem nunca escolheu. Enquanto os idiomas estiverem ocultos, vale sempre pt-BR.
- **Troca de idioma:** baixa o catálogo, guarda os rascunhos de chat, grava a escolha e recarrega a página. Se o catálogo falhar ou a gravação for recusada, nada muda e a tela avisa.
- **Preferência:** `localStorage`, por aparelho.
- **Abertura:** prazo único de 3 s para idioma e aparência. Se falhar, abre em pt-BR com aviso e "Tentar de novo"; no primeiro acesso, o aviso sai em pt-BR e inglês.
- **V2:** abre sempre em pt-BR, sem alterar a preferência gravada.
- **Plurais:** `_zero`, `_one` e `_other`. Em pt-BR, `_zero` é obrigatório: a regra padrão daria "0 pendente", e o app mostra "0 pendentes".
- **Formatos:** um único arquivo concentra datas, números, ordenação e busca. pt-BR conserva as formas atuais; os outros usam `Intl`.
- **Erros do servidor:** a resposta ganha `code` e `params`; `detail`, `error` e o texto das exceções não mudam. Código desconhecido, fora do pt-BR, mostra um texto genérico traduzido e "Detalhe do servidor" com o original.
- **Texto do push:** composto no service worker, com o idioma lido da Cache API. O payload ganha `kind`, `label` e `location` e mantém `title` e `body` em pt-BR.
- **Verificações em `npm test`:** paridade entre idiomas, chaves sem uso, texto fixo, formato fora do lugar e `t()` no escopo do módulo em arquivos compartilhados. As de texto fixo e formato valem só nas áreas já migradas.
- **Idioma falso:** cerca de 35% mais longo, para achar texto não traduzido e estouro de layout.
- Nenhuma tabela ou coluna nova no banco.

**Detecção:** vale o primeiro idioma suportado da lista do navegador.

| Navegador | Idioma |
|---|---|
| `pt`, `pt-BR` | português do Brasil |
| `pt-PT` e outras regiões | português de Portugal |
| `en*`, `es*`, `fr*`, `it*` | o próprio |
| `zh*`, inclusive tradicional | chinês simplificado |
| nenhum suportado | inglês |

### Push em Configurações

- **Um botão, "Ativar neste aparelho":** pede a permissão no próprio toque, antes de qualquer espera de rede, porque o iOS exige isso. Só depois registra o service worker, inscreve o aparelho e avisa o servidor.
- **Service worker só ao ativar:** abrir a V3 continua sem registrá-lo.
- **Pedido único:** o primeiro toque e o botão usam a mesma função, então nunca saem dois pedidos ao mesmo tempo.
- **Desativar confere antes de dizer que saiu:** se o navegador mantiver a inscrição, a tela continua "Ativo" e mostra o erro.
- **Uma só notificação:** com push ativo, a aba também notifica pelo service worker, com a mesma `tag`, e uma substitui a outra. Isso precisa ser confirmado no Chromium desktop antes de codar; a T0.2 traz a alternativa.
- **Clique sem recarregar:** o service worker pede à página que abra a conversa. Sem confirmação em 3 s, navega como hoje.

O bloco mostra a primeira situação que se aplicar, nesta ordem:

| Situação | O que a pessoa vê |
|---|---|
| Verificando | aviso de verificação, sem botão |
| Endereço sem HTTPS | orientação para usar HTTPS ou `localhost` |
| iPhone ou iPad fora da Tela de Início | passos para instalar |
| Navegador sem suporte | orientação para atualizar ou trocar |
| Permissão negada | como liberar no navegador ou nos ajustes |
| Servidor sem push | orientação para conferir a instalação do servidor |
| Ativo | "Desativar neste aparelho" |
| Permitido, sem inscrição | "Ativar neste aparelho" |
| Permissão não pedida | "Ativar neste aparelho", com aviso de que o navegador vai perguntar |

### Resultado dos debates

| Objeção | Decisão |
|---|---|
| Traduzir a V2 custa cerca de 18 mil linhas para uma tela de emergência | Aceita: fora do plano, confirmado pelo dono |
| Aparelho novo não consegue ativar push | Aceita: entra neste card, por decisão do dono |
| Trocar o idioma sem recarregar custa caro para uma ação rara | Aceita: recarrega, com rascunhos preservados |
| Exigir 7 idiomas em cada PR | Aceita: pt-BR e inglês durante a extração; os outros 5 em lote |
| O chat por último não fecha, porque outras telas usam peças dele | Aceita em parte: peças compartilhadas primeiro; sem lista de exceções no teste |
| O push traduzido poderia passar do limite de tamanho | Aceita: campos de até 120 caracteres e teste de 3.500 bytes |
| Layout conferido só no fim | Aceita: conferência em navegador real em cada PR |
| Datas e números montados à mão fora da lista | Aceita e ampliada |
| Teste verde não prova que o pt-BR ficou igual | Aceita: script que compara o catálogo com os textos da base |
| Três catálogos por aparelho e até 6 s de espera | Aceita em parte: reserva no build e prazo único, sem carregar a aparência em paralelo |
| Causa do erro sumiria no console | Aceita: detalhe do servidor na tela |
| Lista de fontes chinesas | Aceita: `:lang(zh-CN)` e a fonte do sistema |
| Calar a notificação da aba quando há push pode deixar o aparelho sem aviso | Aceita: aba e push usam o mesmo tipo de notificação |
| O primeiro toque e o botão pediriam a permissão duas vezes | Aceita: pedido único |
| Pedir a permissão só em Configurações | Não adotada: fica como hoje, e o dono pode mudar |
| "Desativar" poderia dizer que desativou sem ter desativado | Aceita: confere antes |
| 1 s é pouco para a página confirmar o clique | Aceita: 3 s, com confirmação ao receber |

Mantidos após o debate: `i18next`, pt-BR embutido, código no servidor com texto na tela, push composto no service worker, detectar o idioma sem gravar e registrar o service worker só ao ativar.

## Onde

- **Push na V3:** `frontend/src/layouts/v3/modules/settings/{PushSettings.jsx,usePushDevice.js}` (criar) e `SettingsScreen.jsx`, `frontend/src/layouts/v3/sessions/ProjectsSessionsProvider.jsx`, `frontend/src/services/{notifier,pushSubscription,api}.js`, `frontend/public/sw.js`, `README.md`
- **Base:** `frontend/src/i18n/` (criar), `frontend/src/test/pseudoLanguage.js` (criar), `frontend/src/utils/imeComposition.js` (criar), `frontend/scripts/vite-locale-plugin.mjs` e `verify-pt-br-catalog.mjs` (criar), `frontend/{package.json,package-lock.json,vite.config.js}`, `frontend/src/main.jsx`, `frontend/src/boot/runBoot.js`, `frontend/src/layouts/v3/{bootV3,AppV3}.jsx`, `frontend/src/layouts/v3/components/LanguageBootNotice/` (criar)
- **Seletor:** `frontend/src/layouts/v3/modules/settings/LanguageSettings.jsx` (criar) e `GeneralSettings.jsx`
- **Telas:** `frontend/src/layouts/v3/` (shell, `components`, `sessions` e todos os `modules`) e `theme/base.css`
- **Compartilhados:** `frontend/src/{services,hooks,utils,terminal}`, só o que a V3 usa
- **Texto do push:** `frontend/public/sw.js`, `backend/app/{push_payload,push_service}.py`
- **Servidor:** `backend/app/api_errors.py` (criar), `backend/app/{main,models,card_store,image_validation,card_attachment_files,workspaces_api,workspace_store,folder_validation,file_access,file_serving,viewer_api,artifacts_api,session_provisioner}.py`, `backend/app/chat/{service,commands,store}.py`

## Fases e tarefas

Cada tarefa é um PR que entra na `main` sozinho; a tradução em lote (T5.2) é um PR por idioma. Até a T6.3 o usuário só percebe a Fase 0, a proteção de composição (T1.7), ajustes de CSS comum (T3.2) e o aviso de falha de rede em Configurações (T3.1). Tamanhos: P, M e G.

### Fase 0: push na V3 (independente da tradução, em pt-BR)

A ordem é obrigatória.

- **T0.3** (P): O clique no push abre a conversa sem recarregar a V3. Independente.
- **T0.2** (M): Aba e push com o mesmo tipo de notificação, sem duplicar; ordem certa dos eventos na abertura. Depende de T0.3.
- **T0.1** (M): Bloco "Neste aparelho", com todos os estados, ativar e desativar. Depende de T0.2.

### Fase 1: base

- **T1.1** (M): Dependências, núcleo com pt-BR embutido, idiomas, preferência, detecção, glossário e fronteiras. `?i18nPreview=1` liga a prévia dos idiomas ocultos, lida antes de qualquer render. Independente.
- **T1.2** (M): Plugin de build com um arquivo por idioma e lacunas preenchidas. Depende de T1.1.
- **T1.3** (M): Idioma antes do layout, prazo comum de 3 s, `<html lang>`, V2 em pt-BR e aviso de falha. O primeiro acesso fora do pt-BR espera o catálogo. Depende de T1.1.
- **T1.4** (M): Formatadores, com pt-BR idêntico ao atual e instâncias de `Intl` reaproveitadas. Depende de T1.1.
- **T1.5** (P): `describeServerError` e leitura única dos códigos do servidor. Depende de T1.1.
- **T1.6** (G): Verificações automáticas, idioma falso e script de comparação do pt-BR. Depende de T1.1.
- **T1.7** (P): Regra única para Enter durante a composição de caracteres, em 7 campos. Independente.
- **T1.8** (M): Seletor, oculto até a liberação. Marca o idioma que está na tela; tocar nele grava sem recarregar. Depois da recarga, anuncia "Idioma alterado" e devolve o foco. Depende de T1.2, T1.3 e T0.1.

### Fase 2: contrato do servidor (em paralelo à 3)

- **T2.1** (M): Exceção com código e handler; códigos nos validadores próprios. Depende de T1.5.
- **T2.2** (M): Cards, colunas, anexos e imagens. Depende de T2.1.
- **T2.3** (P): Workspaces e pastas: conferir códigos e acrescentar `params`. Depende de T1.5.
- **T2.4** (M): Arquivos, visualizador e artefatos, inclusive por item da importação. Depende de T2.1.
- **T2.5** (M): Falha ao abrir terminal, pastas ignoradas e descrição padrão dos comandos `/`. Depende de T2.1.
- **T2.6** (M): Textos dos códigos em pt-BR e inglês, inclusive os de modelo recusado, e teste que exige texto para cada código. Depende de T2.2 a T2.5.
- **T2.7** (P): Campos novos do push, sem mudar `title` e `body`. Depende de T1.5.

### Fase 3: telas da V3

Todo PR de tela move o texto sem mudar comportamento, troca os formatos da área, inclui a área nas verificações, testa com o idioma falso, traz um caso em inglês para cada erro e decisão tocados e confere 360, 800 e 1280px em navegador real.

- **T3.1** (G): Serviços, hooks, utilitários e terminal compartilhados. Depende de T0.1, T1.4, T1.5 e T1.6.
- **T3.2** (M): Shell, componentes e CSS comum que estoura. Depende de T1.4 e T1.6.
- **T3.3** (G): Peças de projetos, automações e board usadas por outras áreas. `runErrors.js` passa a decidir por código, não por frase. Depende de T3.1 e T3.2.
- **T3.4** (M): Visualizador e gaveta de chats. Depende de T3.1, T3.2 e T2.4.
- **T3.5a** (M): Rótulos e diálogos que o chat empresta a outras telas, inclusive a escolha do modelo. Depende de T3.3 e T2.5.
- **T3.5b** (M): Balões e terminal que o chat empresta, inclusive os textos de copiar. Depende de T3.4 e T3.5a.
- **T3.6** (M): Configurações, com os textos da Fase 0, e Tarefas. Depende de T3.1, T3.2 e T0.1.
- **T3.7** (G): Board, inclusive os sinais de perguntas e da última execução no cartão. Depende de T3.3, T3.4 e T2.2.
- **T3.8** (M): Sessões e Artefatos. Depende de T3.4, T3.5a e T2.4.
- **T3.9** (G): Projetos. Depende de T3.4, T3.5a e T2.3.
- **T3.10** (M): Dashboard e grade ao vivo. Depende de T3.5b.
- **T3.11** (G): Automações: lista e execuções. Depende de T3.4 e T3.5a.
- **T3.12** (M): Automações: regras e mensagens do editor. Depende de T3.3.
- **T3.13** (G): Automações: telas do editor. Depende de T3.4, T3.5a, T3.12 e T2.6.
- **T3.14** (G): Restante do chat. Depende de T3.5a, T3.5b, T3.9 e T2.5.
- **T3.15** (M): Rascunhos preservados na recarga, com confirmação se houver mensagem na fila ou se a gravação falhar. Fazer antes ou depois da T3.14, não ao mesmo tempo. Depende de T1.8.

### Fase 4: notificações traduzidas

- **T4.1** (P): Notificação da aba aberta. Depende de T0.2, T2.7 e T3.1.
- **T4.2** (M): Push composto no service worker, com pt-BR em qualquer falha. Depende de T0.3, T1.3, T2.7 e T3.1.
- **T4.3** (P): Teste de igualdade entre os dois canais e o servidor. Depende de T4.1 e T4.2.

### Fase 5: os outros 5 idiomas

- **T5.1** (P): Fechar o glossário e congelar textos de tela até a liberação. Depende das Fases 2, 3 e 4.
- **T5.2** (G): Traduzir, um PR por idioma, com segunda passada que retraduz para pt-BR e aponta divergências. Depende de T5.1.
- **T5.3** (P): A verificação passa a exigir os 7 idiomas. Depende de T5.2.

### Fase 6: liberação

- **T6.1** (M): Verificações em tudo menos a V2, regra para chinês e inspeção nos dois temas. Depende de T5.3.
- **T6.2** (M): Teste manual em aparelho real: push ativado pela V3, primeiro acesso com navegador em outros idiomas, teclado chinês, terminal e chat em andamento. Depende de T0.1, T4.3 e T5.3.
- **T6.3** (P): Liberar os 7 idiomas de uma vez, com nota de versão. A mesma linha liga a detecção, e desfazê-la devolve todos ao pt-BR. Depende de T6.1, T6.2 e T3.15.

## Critérios de aceitação

- **CA01**: Na V3, Configurações > Geral lista exatamente 7 idiomas, cada um no próprio idioma, com o atual marcado. Quem escolheu um idioma que não lê consegue voltar seguindo os ícones.
- **CA02**: Escolher "English" troca a tela sem outro passo e continua valendo após recarregar ou reabrir. Outro aparelho não muda. Percorrer a lista com Tab não troca o idioma.
- **CA03**: Em cada idioma além do pt-BR, as telas, os diálogos e os avisos da V3 não mostram texto de interface em português, inclusive para leitor de tela. O conteúdo do usuário não muda.
- **CA04**: Em inglês, espanhol, francês e chinês, prazo, horário, o número 12345 e contadores com 0, 1 e 2 itens saem no formato do idioma, e `<html lang>` acompanha. Em francês, a ordem é "Eau", "Été", "Zèbre" e a busca "ete" encontra "Été".
- **CA05**: Em inglês, workspace sem nome, pasta repetida, menu `/` (comando com a descrição padrão) e editor de automação mostram textos em inglês.
- **CA06**: Em aparelhos com push ativo, inclusive os ativados pela V3, cada um recebe no seu idioma, e o texto da aba aberta na V3 é idêntico ao do push. No iPhone e no iPad, a parte traduzida é conferida depois da liberação.
- **CA07**: Chave ou variável faltando nos idiomas exigidos (pt-BR e inglês até a tradução em lote; depois os 7), ou texto fixo novo em área migrada, faz `npm test` falhar.
- **CA08**: Em pt-BR, os textos, datas e números que já existiam ficam iguais, e as suítes passam sem reescrita em massa. Exceção: sem rede, o aviso de erro em Configurações passa de inglês para português.
- **CA09**: Em francês, italiano e chinês, a 360px e em tablet, não há corte, sobreposição, rolagem horizontal nem quadrados no lugar de caracteres. Enter durante a composição não envia nem salva.
- **CA10**: O build gera um arquivo por idioma, e o aparelho baixa só o que usa, além do pt-BR embutido.
- **CA11**: Em aparelho sem idioma escolhido, depois da liberação: navegador em inglês abre em inglês; em `pt-PT`, em português de Portugal; em alemão, sem outro idioma da lista, em inglês. Antes da liberação, abre em pt-BR.
- **CA12**: Em Configurações da V3, um aparelho novo pede a permissão, ativa e recebe aviso com o app fechado. Permissão negada, endereço sem HTTPS, iPhone ou iPad não instalado e servidor sem push mostram a orientação. Desativar para de receber.
- **CA13**: Com a aba da V3 aberta e o push ativo, aparece uma só notificação, e o clique abre a conversa sem recarregar nem perder rascunho.
- **CA14**: Trocar o idioma preserva o rascunho de chat; a resposta e o comando em andamento seguem.
- **CA15**: Enquanto a cobertura não estiver completa, o usuário não vê o seletor, e a interface fica em pt-BR mesmo com o navegador em inglês.
- **CA16**: Se o idioma não carregar ao trocar, a tela fica no atual; ao abrir, abre em pt-BR. Nos dois casos avisa e permite tentar de novo, sem apagar a escolha. No primeiro acesso, o aviso sai em pt-BR e inglês.
- **CA17**: Texto sem tradução mostra a reserva; nunca chave crua, `undefined`, variável não preenchida ou vazio.
- **CA18**: Erro desconhecido, fora do pt-BR, mostra mensagem traduzida com o detalhe do servidor, e a tela continua utilizável.
- **CA19**: O que os agentes recebem em caso de erro não muda.
- **CA20**: Se a V3 falhar e a V2 abrir, ela aparece inteira em pt-BR; quando a V3 volta, ela e o push seguem no idioma escolhido.

## Fora de escopo

- Traduzir a V2
- Escolher o idioma padrão no instalador
- Conteúdo criado por usuário ou agentes, inclusive nomes padrão gravados no banco ("A Fazer", "Grade 1")
- Respostas dos agentes, prompts, ferramentas MCP, logs e saída do terminal
- Rotas, campos da API e valores gravados no banco
- Traduzir o README, a documentação e a descrição do `manifest.webmanifest`
- Outros idiomas e escrita da direita para a esquerda
- Atalho do seletor fora de Configurações e atalho oculto para ligar a prévia no app instalado
- Revisão das traduções por falante nativo

## Contingências pré-autorizadas

- **C1**: Se algum pacote do `package-lock.json` não apontar para o registro público do npm, refazer a instalação antes do commit. Parar e reportar se não instalar pelo registro público.
- **C2**: Se a prévia não ligar pelo endereço, ler e gravar dentro de `initLanguage`, antes de qualquer render.
- **C3**: Se o catálogo falhar ao trocar, o primeiro "Tentar de novo" repete; depois o botão vira "Recarregar", sem gravar a preferência. Parar e reportar se falhar após a recarga.
- **C4**: `Intl` usado para cálculo ou leitura fica como está, com `// i18n-ignore: <motivo>`. Parar e reportar se o resultado for exibido.
- **C5**: Teste em outro idioma usa um arquivo por idioma, definido antes do primeiro import da tela.
- **C6**: A descrição de um comando `/` só é traduzida se o texto exibido for o padrão; a que vem do disco ou da CLI aparece como veio.
- **C7**: Falha do `fetch` continua `TypeError`, e `HTTP <status>` não muda de formato.
- **C8**: O widget "Esperando você" aparece traduzido, mas é gravado em português. "Grade N" é traduzido só na sugestão, ao criar.
- **C9**: Código que decide comparando frase de tela passa a decidir por código antes da extração, com um caso em inglês.
- **C10**: Texto com `{{…}}` literal recebe o trecho como variável, com teste do pt-BR exato.
- **C11**: Se a troca não terminar em recarga, apagar os rascunhos guardados na hora.
- **C12**: Ler e apagar os rascunhos uma vez na abertura, nunca durante o render.
- **C13**: Texto novo que entrar durante a tradução em lote vai num PR único antes da T5.3. Parar e reportar se passar de 50 chaves.
- **C15**: Se um teste atual falhar na extração, corrigir o catálogo, não o teste, salvo os que apontam a posição do texto no código. Parar e reportar se mais de 5 arquivos de teste precisarem mudar no mesmo PR.

O número que falta na sequência era a espera pelo card 423, que deixou de existir.

## Suposições adotadas

- Os dois efeitos descritos no início: a troca para o idioma do navegador na liberação e o pedido de permissão no primeiro toque.
- Vale o primeiro idioma suportado da lista do navegador, não só o primeiro item: alemão seguido de português abre em português. É interpretação da resposta 1; a leitura literal daria inglês.
- Chinês tradicional abre em chinês simplificado; português de outras regiões, em português de Portugal.
- Ativar push vale por aparelho e sempre depende de um toque; o interruptor geral de notificações continua valendo para toda a instalação.
- "Chinês" é o mandarim em chinês simplificado, e o "botão" é um seletor em Configurações.
- Ao trocar o idioma, filtros e abas em memória voltam ao início; outras abas mudam quando forem recarregadas.
- Uma aba da V2 emite notificação em pt-BR, mesmo que o aparelho use outro idioma, e pode duplicar o aviso do push no Chromium desktop.
- Fora do pt-BR, nome de chat acima de 120 caracteres aparece cortado na notificação.
- Notificações já entregues e textos já gravados no banco não mudam.
- TaskNexus, nomes dos pets e termos técnicos não são traduzidos.
- Os tamanhos são estimativa por leitura do código; o estado dos cards em paralelo é o de 2026-12-30 e precisa ser reconferido ao começar.

## Riscos

- Na liberação, a tela de quem nunca escolheu idioma pode mudar. Mitigação: nota de versão com o caminho do seletor; desfazer uma linha devolve todos ao pt-BR.
- Permissão de notificação negada não pode ser pedida de novo pelo app. Mitigação: pedido único e orientação para liberar no navegador ou nos ajustes.
- No iPhone e no iPad, o pedido do primeiro toque provavelmente não aparece. Mitigação: o botão em Configurações é o caminho.
- Push não testado em Android nem iOS. Mitigação: teste manual antes de liberar; em falha de idioma, a notificação sai em pt-BR.
- Casos aceitos do push: um aviso fechado muito rápido pode voltar uma vez; aba antiga espera 3 s no clique; com o banco recriado, o aparelho pode ficar sem som até reativar.
- Volume alto e conflito com trabalho em paralelo: cards 349 (PR #98), 342 e 441 e a branch `fix/board-portrait-tablet`. Mitigação: PRs curtos, um por área, que só extraem texto.
- A suíte roda em português, e certas falhas só aparecem nos outros idiomas. Mitigação: um caso em inglês para cada erro e decisão tocados.
- Texto sem teste mudar em pt-BR. Mitigação: script de comparação com a base; frases recompostas declaradas no PR.
- Rótulo preso no idioma errado em arquivos compartilhados com a V2. Mitigação: `t()` só dentro de função, com teste.
- A tradução do chat piorar a abertura rápida de conversas longas. Mitigação: comparar o tempo antes e depois da T3.5b e da T3.14.
- Tradução automática sem revisão de falante nativo. Mitigação: glossário, contexto por chave e segunda passada de conferência.
- Service worker antigo ativo até o navegador atualizar. Mitigação: manter `title` e `body` no payload.
- Textos longos no menu de 72px, em chips, botões e cabeçalhos. Mitigação: CSS comum corrigido cedo e conferência por PR.
- `npm run build` grava `frontend/dist`, que a instância principal serve. Mitigação: usar `npm run build:v3`.

## Como verificar

- Frontend: `cd frontend && npm test`
- Build: `cd frontend && npm run build:v3`
- pt-BR igual ao atual (a partir da T1.6): `cd frontend && node scripts/verify-pt-br-catalog.mjs --base origin/main`
- Backend: a partir de `backend/`, `python -m pytest -q` no ambiente virtual do projeto; os testes dos adaptadores MCP devem passar sem edição.
- Manual: 360, 800 e 1280px; ativar push num aparelho novo; uma só notificação no desktop com a aba aberta; pedido de permissão no iPhone ou iPad instalado; teclado chinês no tablet; troca de idioma com rascunho, chat respondendo e terminal em uso.
