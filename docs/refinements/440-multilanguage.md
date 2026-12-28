# Card 440: Versão multilíngue

A interface atual (V3) passa a sair em 7 idiomas, escolhidos em Configurações > Geral: português do Brasil, português de Portugal, inglês, espanhol, francês, italiano e chinês simplificado. Os textos saem do código e vão para catálogos por idioma; o servidor manda um código junto da mensagem, e a tela traduz. Os idiomas novos ficam ocultos até tudo estar traduzido, e em português do Brasil nada muda.

Status: **rascunho, aguardando 4 respostas** (2026-12-28). Nada implementado. O plano assume a opção recomendada de cada pergunta.

## Perguntas em aberto

### 1. Quando alguém abre o TaskNexus em um aparelho que ainda não escolheu idioma, em qual idioma a tela deve aparecer?

- A) Sempre em português do Brasil. Nada muda para quem já usa; quem quiser outro idioma escolhe em Configurações.
- B) No idioma do navegador, se for um dos 7; se não for, em inglês. Quem já usa o app e nunca escolheu idioma pode ver a tela mudar sozinha quando os idiomas forem liberados, e a primeira abertura espera o idioma carregar.

Recomendação: A: ninguém é surpreendido e a troca é sempre uma escolha da pessoa. Escolher B acrescenta pouco trabalho.

### 2. O idioma escolhido deve valer só no aparelho em que você escolheu ou em todos ao mesmo tempo?

- A) Só naquele aparelho, como já acontece com o tema. O celular pode ficar em inglês e o tablet em português, e cada um recebe notificações no seu idioma.
- B) Em todos: trocar em um muda nos outros quando forem recarregados. As notificações saem no mesmo idioma em todos, e a escolha passa a ser guardada no servidor.

Recomendação: A: segue o que o tema já faz e permite idiomas diferentes por aparelho. Escolher B acrescenta uma tarefa média no servidor.

### 3. A interface antiga (V2) também deve ser traduzida?

Nenhum botão leva mais a ela: hoje ela só aparece se a interface atual falhar ao carregar ou em uma aba antiga que já estava nela.

- A) Não. Ela continua em português do Brasil, como tela de emergência. Quem usa outro idioma e cair nela verá português até a interface atual voltar.
- B) Sim. Ela ganha os 7 idiomas e um seletor próprio. É uma fase a mais, de 5 a 7 entregas, com cerca de 31% a mais de código de tela para traduzir, e a liberação demora mais.

Recomendação: A: é muito trabalho para uma tela que quase ninguém alcança.

### 4. Este trabalho deve também permitir ativar o push pela interface atual?

As notificações que chegam com o app fechado (push) hoje só podem ser ativadas pela interface antiga, que não tem mais botão de acesso.

- A) Não, fica para um card separado. Aqui, só quem já recebe essas notificações passa a recebê-las no próprio idioma. Aparelho novo continua sem conseguir ativar, como hoje.
- B) Sim, entra neste card. Configurações ganha "Ativar push neste dispositivo", com uma tarefa média a mais e teste em aparelho novo.

Recomendação: A: ativar push é uma função própria e não depende da tradução. Se receber push em aparelho novo é urgente, escolha B.

## Perguntas que podem esperar

Não impedem o começo.

### 5. Ainda há um Android e um iPhone ou iPad recebendo notificações com o app fechado?

Eles são necessários para testar as notificações traduzidas. A resposta é necessária antes do teste em aparelho (T6.2).

- A) Testar nos aparelhos que ainda recebem, liberar os idiomas e deixar registrado o tipo que não foi testado.
- B) Só liberar depois de testar nos dois tipos. Se faltar um, será preciso antes criar a ativação de push na interface atual (pergunta 4, opção B).

Recomendação: A: se o aparelho não souber o idioma, a notificação continua chegando em português.

No iPhone e no iPad, testar antes da liberação ainda exige um atalho oculto e temporário (7 toques no título "Configurações"), porque o app instalado não tem barra de endereço. Ele não está no plano e depende de aprovação; sem ele, esse teste não acontece antes de liberar.

### 6. O que entra primeiro: a reabertura rápida dos chats (card 423) ou a tradução do chat?

As duas mexem nos mesmos arquivos. A resposta é necessária antes da T3.5.

- A) A reabertura rápida primeiro. A tradução do chat e de boa parte das telas espera por ela.
- B) A tradução do chat já, e a reabertura rápida resolve os conflitos depois.

Recomendação: A: a reabertura rápida já tem código e muda o funcionamento do chat; mover textos é mais fácil de refazer. Enquanto isso, adianta-se o que não depende do chat.

## O quê

- Seletor em Configurações > Geral com exatamente 7 idiomas, cada um escrito no próprio idioma. É uma lista de botões: Tab percorre, e Enter, Espaço ou toque troca na hora.
- Todos os textos da V3 seguem o idioma: telas, diálogos, avisos, estados vazios, título da aba, dicas, campos, textos para leitor de tela e anúncios de arrastar e soltar.
- Datas, horas, números, plurais, ordenação, busca e o `lang` da página seguem o idioma. Em pt-BR a saída atual é conservada.
- Erros, avisos e catálogos do servidor aparecem no idioma escolhido, sem mudar o que os agentes recebem.
- Notificações saem no idioma do aparelho, com o mesmo texto na aba aberta e no push.
- Texto sem tradução cai em um idioma de reserva; nunca aparece chave crua ou vazio.
- Enter durante a composição de caracteres chineses não envia nem salva.

## Por quê

Hoje o TaskNexus só pode ser usado por quem lê português, porque os textos estão fixos no código da tela e do servidor. Quem usa em português do Brasil não deve perceber mudança.

## Arquitetura decidida

- **Biblioteca:** `i18next` e `react-i18next` (cerca de 24 KB gzip), sempre atrás de `frontend/src/i18n`, que não importa nada do resto do app.
- **Catálogos:** um arquivo por idioma e área, com chaves em inglês e frase inteira por chave. Glossário fixa os termos: a V3 chama `workspace` de "Projeto" e `project` de "Pasta".
- **Carga:** o pt-BR vai embutido e é síncrono, o que mantém válidos os testes atuais. Os outros são um arquivo cada, baixado só por quem usa.
- **Reserva:** português de Portugal cai em pt-BR; espanhol, italiano, francês e chinês caem em inglês; inglês cai em pt-BR. A lacuna é preenchida no build.
- **Troca de idioma:** baixa o catálogo, guarda os rascunhos de chat, grava a escolha e recarrega a página. Se o catálogo falhar ou a gravação for recusada, nada muda e a tela avisa.
- **Preferência:** `localStorage`, por aparelho. Idioma não liberado ou valor inválido vira pt-BR.
- **Abertura:** prazo único de 3 s para idioma e aparência. Se falhar, abre em pt-BR com aviso e "Tentar de novo".
- **V2:** abre sempre em pt-BR, sem alterar a preferência gravada.
- **Plurais:** `_zero`, `_one` e `_other`. Em pt-BR, `_zero` é obrigatório: a regra padrão daria "0 pendente", e o app mostra "0 pendentes".
- **Formatos:** um único arquivo concentra datas, números, ordenação e busca. pt-BR conserva as formas atuais; os outros usam `Intl`.
- **Erros do servidor:** a resposta ganha `code` e `params`; `detail`, `error` e o texto das exceções não mudam. Código desconhecido, fora do pt-BR, mostra um texto genérico traduzido e "Detalhe do servidor" com o original.
- **Push:** o texto é composto no service worker, com o idioma lido da Cache API. O payload ganha `kind`, `label` e `location` e mantém `title` e `body` em pt-BR.
- **Verificações em `npm test`:** paridade entre idiomas, chaves sem uso, texto fixo, formato fora do lugar e `t()` no escopo do módulo em arquivos compartilhados. As de texto fixo e formato valem só nas áreas já migradas.
- **Idioma falso:** cerca de 35% mais longo, para achar texto não traduzido e estouro de layout.
- Nenhuma tabela ou coluna nova no banco.

### Resultado do debate

| Objeção | Decisão |
|---|---|
| Traduzir a V2 custa cerca de 18 mil linhas para uma tela de emergência | Aceita: fora do plano, com pergunta ao dono |
| Aparelho novo não consegue ativar push | Aceita: card separado, com pergunta ao dono |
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

Mantidos após o debate: `i18next`, pt-BR embutido, código no servidor com texto na tela, e push composto no service worker.

## Onde

- **Base:** `frontend/src/i18n/` (criar), `frontend/scripts/vite-locale-plugin.mjs` e `verify-pt-br-catalog.mjs` (criar), `frontend/{package.json,package-lock.json,vite.config.js}`, `frontend/src/main.jsx`, `frontend/src/boot/runBoot.js`, `frontend/src/layouts/v3/bootV3.jsx`
- **Seletor:** `frontend/src/layouts/v3/modules/settings/LanguageSettings.jsx` (criar) e `GeneralSettings.jsx`
- **Telas:** `frontend/src/layouts/v3/` (shell, `components`, `sessions` e todos os `modules`) e `theme/base.css`
- **Compartilhados:** `frontend/src/{services,hooks,utils,terminal}`, só o que a V3 usa
- **Push:** `frontend/public/sw.js`, `backend/app/{push_payload,push_service}.py`
- **Servidor:** `backend/app/api_errors.py` (criar), `backend/app/{main,models,card_store,image_validation,card_attachment_files,workspaces_api,workspace_store,folder_validation,file_access,file_serving,viewer_api,artifacts_api,session_provisioner}.py`, `backend/app/chat/{service,commands,store}.py`

## Fases e tarefas

Cada tarefa é um PR que entra na `main` sozinho; a tradução em lote (T5.2) é um PR por idioma. Nada muda para o usuário até a T6.3, salvo a proteção de composição (T1.7), ajustes de CSS comum (T3.2) e o aviso de falha de rede em Configurações (T3.6). Tamanhos: P, M e G.

### Fase 1: base

- **T1.1** (M): Dependências, núcleo com pt-BR embutido, idiomas, preferência, glossário e fronteiras. `?i18nPreview=1` liga a prévia dos idiomas ocultos, lida antes de qualquer render.
- **T1.2** (M): Plugin de build com um arquivo por idioma e lacunas preenchidas. Depende de T1.1.
- **T1.3** (M): Idioma antes do layout, prazo comum de 3 s, `<html lang>`, V2 em pt-BR e aviso de falha. Depende de T1.1.
- **T1.4** (M): Formatadores, com pt-BR idêntico ao atual. Depende de T1.1.
- **T1.5** (P): `describeServerError` e leitura única dos códigos do servidor. Depende de T1.1.
- **T1.6** (G): Verificações automáticas, idioma falso e script de comparação do pt-BR. Depende de T1.1.
- **T1.7** (P): Regra única para Enter durante a composição de caracteres, em 7 campos. Independente.
- **T1.8** (M): Seletor, oculto até a liberação. Depois da recarga, anuncia "Idioma alterado" e devolve o foco. Depende de T1.2 e T1.3.

### Fase 2: contrato do servidor (em paralelo à 3)

- **T2.1** (M): Exceção com código e handler; códigos nos validadores próprios. Depende de T1.5.
- **T2.2** (M): Cards, colunas, anexos e imagens. Depende de T2.1.
- **T2.3** (P): Workspaces e pastas: conferir códigos e acrescentar `params`. Depende de T1.5.
- **T2.4** (M): Arquivos, visualizador e artefatos, inclusive por item da importação. Depende de T2.1.
- **T2.5** (M): Falha ao abrir terminal, pastas ignoradas e descrição padrão dos comandos `/`. Depende de T2.1.
- **T2.6** (M): Textos dos códigos em pt-BR e inglês, e teste que exige texto para cada código. Fecha a fase.
- **T2.7** (P): Campos novos do push, sem mudar `title` e `body`. Depende de T1.5.

### Fase 3: telas da V3

Todo PR de tela move o texto sem mudar comportamento, troca os formatos da área, inclui a área nas verificações, testa com o idioma falso e confere 360, 800 e 1280px em navegador real.

- **T3.1** (G): Serviços, hooks, utilitários e terminal compartilhados. Depende de T1.4, T1.5 e T1.6.
- **T3.2** (M): Shell, componentes e CSS comum que estoura. Depende de T1.4 e T1.6.
- **T3.3** (G): Peças de projetos e automações usadas por outras áreas. `runErrors.js` passa a decidir por código, não por frase. Depende de T3.1 e T3.2.
- **T3.4** (M): Visualizador e gaveta de chats. Depende de T3.1, T3.2 e T2.4.
- **T3.5** (G): O que o chat empresta a outras telas. Depende de T3.1, T3.2, T2.5 e do card 423.
- **T3.6** (M): Configurações e Tarefas. Depende de T3.1 e T3.2.
- **T3.7** (G): Board. Depende de T3.3, T3.4 e T2.2. Combinar com o card 424.
- **T3.8** (M): Sessões e Artefatos. Depende de T3.3, T3.4, T3.5 e T2.4.
- **T3.9** (G): Projetos. Depende de T3.3, T3.4, T3.5 e T2.3.
- **T3.10** (M): Dashboard e grade ao vivo. Depende de T3.3, T3.4 e T3.5.
- **T3.11** (G): Automações: lista e execuções. Depende de T3.3, T3.4 e T3.5.
- **T3.12** (M): Automações: regras e mensagens do editor. Depende de T3.3, T3.4 e T3.5.
- **T3.13** (G): Automações: telas do editor. Depende de T3.12 e T2.6.
- **T3.14** (G): Restante do chat. Depende de T3.3, T3.4, T3.5, T2.5 e do card 423. Combinar com os cards 349, 438 e 439.
- **T3.15** (M): Rascunhos preservados na recarga, com confirmação se houver mensagem na fila ou se a gravação falhar. Depende de T1.8, T3.1, T3.2 e do card 423.

### Fase 4: notificações

- **T4.1** (P): Notificação da aba aberta. Depende de T2.7 e T3.1.
- **T4.2** (M): Push composto no service worker, com pt-BR em qualquer falha. Depende de T2.7 e T3.1.
- **T4.3** (P): Teste de igualdade entre os dois canais e o servidor. Depende de T4.1 e T4.2.

### Fase 5: os outros 5 idiomas

- **T5.1** (P): Fechar o glossário e congelar textos de tela até a liberação. Depende das Fases 2, 3 e 4.
- **T5.2** (G): Traduzir, um PR por idioma, com segunda passada que retraduz para pt-BR e aponta divergências. Depende de T5.1.
- **T5.3** (P): A verificação passa a exigir os 7 idiomas. Depende de T5.2.

### Fase 6: liberação

- **T6.1** (M): Verificações em tudo menos a V2, regra para chinês e inspeção nos dois temas. Depende de T5.3.
- **T6.2** (M): Teste manual em aparelho real: push já ativo, teclado chinês, terminal e chat em andamento. Depende de T5.3 e T3.15.
- **T6.3** (P): Liberar os 7 idiomas. Reverter é desfazer uma linha. Depende de T6.1, T6.2 e T3.15.

### O que muda com outra resposta

- **Pergunta 1, B:** mudam T1.1, T1.3 e o teste da T6.3. Acréscimo pequeno.
- **Pergunta 2, B:** entra uma tarefa média no servidor; mudam T1.1, T1.3, T1.8, T2.7 e T4.2.
- **Pergunta 3, B:** entra uma fase antes da 5; mudam T1.3, T1.8, T4.1, T5.2 e T6.1.
- **Pergunta 4, B:** entra uma tarefa média antes da T4.2; a T6.2 inclui aparelho novo.

## Critérios de aceitação

- **CA01**: Na V3, Configurações > Geral lista exatamente 7 idiomas, cada um no próprio idioma, com o atual marcado. Quem escolheu um idioma que não lê consegue voltar seguindo os ícones.
- **CA02**: Escolher "English" troca a tela sem outro passo e continua valendo após recarregar ou reabrir. Outro aparelho não muda. Percorrer a lista com Tab não troca o idioma.
- **CA03**: Em cada idioma além do pt-BR, as telas, os diálogos e os avisos da V3 não mostram texto de interface em português, inclusive para leitor de tela. O conteúdo do usuário não muda.
- **CA04**: Em inglês, espanhol, francês e chinês, prazo, horário, o número 12345 e contadores com 0, 1 e 2 itens saem no formato do idioma, e `<html lang>` acompanha. Em francês, a ordem é "Eau", "Été", "Zèbre" e a busca "ete" encontra "Été".
- **CA05**: Em inglês, workspace sem nome, pasta repetida, menu `/` (comando com a descrição padrão) e editor de automação mostram textos em inglês.
- **CA06**: Em aparelhos com push já ativo, cada um recebe no seu idioma, e o texto da aba aberta na V3 é idêntico ao do push.
- **CA07**: Chave ou variável faltando nos idiomas exigidos (pt-BR e inglês até a tradução em lote; depois os 7), ou texto fixo novo em área migrada, faz `npm test` falhar.
- **CA08**: Em pt-BR, textos, datas e números ficam iguais, e as suítes passam sem reescrita em massa. Exceção: sem rede, o aviso de erro em Configurações passa de inglês para português.
- **CA09**: Em francês, italiano e chinês, a 360px e em tablet, não há corte, sobreposição, rolagem horizontal nem quadrados no lugar de caracteres. Enter durante a composição não envia nem salva.
- **CA10**: O build gera um arquivo por idioma, e o aparelho baixa só o que usa, além do pt-BR embutido.
- **CA11**: Trocar o idioma preserva o rascunho de chat; a resposta e o comando em andamento seguem.
- **CA12**: Enquanto a cobertura não estiver completa, o usuário não vê o seletor.
- **CA13**: Se o idioma não carregar ao trocar, a tela fica no atual; ao abrir, abre em pt-BR. Nos dois casos avisa e permite tentar de novo, sem apagar a escolha.
- **CA14**: Texto sem tradução mostra a reserva; nunca chave crua, `undefined`, variável não preenchida ou vazio.
- **CA15**: Erro desconhecido, fora do pt-BR, mostra mensagem traduzida com o detalhe do servidor, e a tela continua utilizável.
- **CA16**: O que os agentes recebem em caso de erro não muda.
- **CA17**: Se a V3 falhar e a V2 abrir, ela aparece inteira em pt-BR; quando a V3 volta, ela e o push seguem no idioma escolhido.
- **CA18**: Aparelho sem idioma escolhido abre em pt-BR (depende da pergunta 1).

## Fora de escopo

- Traduzir a V2 e ativar push pela V3, salvo resposta B nas perguntas 3 e 4
- Conteúdo criado por usuário ou agentes, inclusive nomes padrão gravados no banco ("A Fazer", "Grade 1")
- Respostas dos agentes, prompts, ferramentas MCP, logs e saída do terminal
- Rotas, campos da API e valores gravados no banco
- README, documentação e descrição do `manifest.webmanifest`
- Outros idiomas e escrita da direita para a esquerda
- Atalho do seletor fora de Configurações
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
- **C14**: Se o card 423 não tiver entrado na vez da T3.5, seguir com T3.6, T3.7 e as Fases 2 e 4. Parar e reportar se só restar o que depende da T3.5.
- **C15**: Se um teste atual falhar na extração, corrigir o catálogo, não o teste, salvo os que apontam a posição do texto no código. Parar e reportar se mais de 5 arquivos de teste precisarem mudar no mesmo PR.

## Suposições adotadas

- As perguntas estão sem resposta. O plano segue a opção A em todas, e nada está aprovado.
- "Chinês" é o mandarim em chinês simplificado, e o "botão" é um seletor em Configurações.
- Ao trocar o idioma, filtros e abas em memória voltam ao início; outras abas mudam quando forem recarregadas.
- Uma aba da V2 emite notificação em pt-BR, mesmo que o aparelho use outro idioma; o push segue o idioma escolhido.
- Fora do pt-BR, nome de chat acima de 120 caracteres aparece cortado na notificação.
- Notificações já entregues e textos já gravados no banco não mudam.
- TaskNexus, nomes dos pets e termos técnicos não são traduzidos.
- Os tamanhos são estimativa por leitura do código; o estado dos cards em paralelo precisa ser reconferido ao começar.

## Riscos

- Volume alto e conflito com cards em paralelo no chat e no board. Mitigação: PRs curtos, um por área, que só extraem texto.
- A suíte roda em português, e certas falhas só aparecem nos outros idiomas. Mitigação: um caso em inglês para cada erro e decisão tocados.
- Texto sem teste mudar em pt-BR. Mitigação: script de comparação com a base; frases recompostas declaradas no PR.
- Rótulo preso no idioma errado em arquivos compartilhados com a V2. Mitigação: `t()` só dentro de função, com teste.
- Tradução automática sem revisão de falante nativo. Mitigação: glossário, contexto por chave e segunda passada de conferência.
- Push traduzido não testado em Android nem iOS. Mitigação: teste manual antes de liberar; em falha, a notificação sai em pt-BR.
- Service worker antigo ativo até o navegador atualizar. Mitigação: manter `title` e `body` no payload.
- Textos longos no menu de 72px, em chips, botões e cabeçalhos. Mitigação: CSS comum corrigido cedo e conferência por PR.
- `npm run build` grava `frontend/dist`, que a instância principal serve. Mitigação: usar `npm run build:v3`.

## Como verificar

- Frontend: `cd frontend && npm test`
- Build: `cd frontend && npm run build:v3`
- pt-BR igual ao atual (a partir da T1.6): `cd frontend && node scripts/verify-pt-br-catalog.mjs --base origin/main`
- Backend: a partir de `backend/`, `python -m pytest -q` no ambiente virtual do projeto; os testes dos adaptadores MCP devem passar sem edição.
- Manual: 360, 800 e 1280px; push em aparelho já inscrito; teclado chinês no tablet; troca de idioma com rascunho, chat respondendo e terminal em uso.
