# Deploy no Windows — detalhes técnicos

Este documento detalha o que acontece por baixo do `.\deploy.ps1` no Windows:
por que a porta padrão é 443, de onde vem o certificado TLS, e o papel do
listener na porta 80. Para o passo a passo básico de "como rodar", veja o
[README](../README.md).

## Por que a 443 funciona sem privilégio de administrador

Portas abaixo de 1024 não exigem elevação no Windows — diferente do Unix, onde
"portas privilegiadas" (`< 1024`) exigem root. O uvicorn abre um socket cru
diretamente, então nenhuma permissão especial é necessária para escutar na
443 ou na 80.

A única ressalva são as reservas do `netsh http show urlacl`: elas valem
apenas para listeners registrados no `http.sys` (o stack HTTP nativo do
Windows, usado por IIS e outros serviços). Como o uvicorn não passa pelo
`http.sys`, essas reservas não afetam o `deploy.ps1` — mas vale rodar
`netsh http show urlacl` antes de tentar subir na 443 se outra aplicação
(IIS, outro serviço) já tiver reservado a porta, para descartar conflito.

No macOS/Linux, `deploy.sh` fica na porta 8000 justamente porque lá a 443
exigiria root de verdade.

## TLS via `tailscale cert`

O modo padrão do `deploy.ps1` usa a porta 443 com um certificado emitido pelo
`tailscale cert` — um certificado Let's Encrypt real para o hostname da sua
máquina na tailnet (formato `<host>.<tailnet>.ts.net`, ex.:
`meuhost.tailnet.ts.net`). Por ser um certificado real (não autoassinado), o
Safari do iPad (ou qualquer outro navegador) abre a página sem aviso de
segurança.

Pré-requisitos:

- Tailscale instalado e a máquina conectada à tailnet.
- **HTTPS Certificates** habilitado nas configurações de DNS da tailnet
  (https://login.tailscale.com/admin/dns). Sem isso, `tailscale cert` falha.

Se você não quiser (ou não puder) habilitar isso, use `-NoTls` para subir em
HTTP puro na porta 80, ou `-Port 8000` para uma porta única sem TLS.

## Redirect da porta 80

Quando o TLS está ativo, um listener mínimo sobe na porta 80
(`scripts/redirect_http_to_https.py`) só para devolver um `301` redirecionando
para `https://`. O objetivo é cobrir o caso comum de digitar o host no
navegador sem esquema (`meuhost.tailnet.ts.net` em vez de
`https://meuhost.tailnet.ts.net`) — sem esse listener, isso cairia em
"connection refused" já que nada mais escuta na 80.

## Canal de hooks (porta de loopback)

O `claude` CLI avisa o backend de que terminou uma resposta chamando
`POST /api/hooks/stop` — é isso que marca a sessão como "precisa de atenção".
Os adaptadores MCP (criar tarefa, criar/mover card) funcionam do mesmo jeito.
Todos rodam na mesma máquina que o backend e falam HTTP simples em
`127.0.0.1`, o que não combina com o modo padrão: em 443 o app só aceita TLS.

Por isso o backend sobe um segundo listener, **exclusivamente em loopback**
(nunca na tailnet), dedicado a essas chamadas. O `deploy.ps1` liga esse
listener na porta 8765 por padrão, via a variável de ambiente
`HOOK_LOOPBACK_PORT`; use `-HookPort <n>` para escolher outra porta ou
`-HookPort 0` para desligar o canal (as notificações param de funcionar).

Se a porta escolhida já estiver ocupada, o backend registra um aviso e sobe
mesmo assim, sem o canal — nenhuma falha desse listener derruba o app.

## Resumo dos modos

```powershell
.\deploy.ps1                # HTTPS na 443 + 80 redirecionando (padrão)
.\deploy.ps1 -NoTls          # HTTP puro na 80, sem certificado
.\deploy.ps1 -Port 8000       # Porta única explícita, sem TLS
.\deploy.ps1 -HookPort 9000   # Canal de hooks na 9000 (padrão: 8765)
.\deploy.ps1 -V3 -Port 8010 -HookPort 8766   # Instância paralela de teste (ver abaixo)
```

## V3 por padrão, V2 como fallback

O build é um só (`npm run build`, servido de `frontend\dist`): abre na V3 e
contém a V2, cada uma num chunk carregado sob demanda. A V2 abre como fallback
quando a V3 não carrega, ou numa aba que já tinha essa escolha; nela, "Ir para a
V3" fica no rodapé da barra lateral (desktop/tablet) e do menu (celular). A
escolha da V2 vale só para a aba (`sessionStorage`, chave `tasknexus.layout`):
recarregar mantém, uma aba nova ou o PWA reaberto voltam para a V3. Nada é
gravado no banco.

## Instância paralela de teste (`-V3`)

`-V3` (o nome é histórico) roda `npm run build:v3`, o mesmo build do deploy
normal com saída em `frontend\dist-v3` (**sem tocar** em `frontend\dist`, que a
produção serve ao vivo), e sobe o uvicorn com `FRONTEND_DIST` apontando para esse
dist; os logs vão para `logs\uvicorn-v3.log`. Sem a flag, `FRONTEND_DIST` é
zerado e a produção serve `frontend\dist`.

`-V3` protege a produção em quatro pontos:

- **Banco:** exige `SESSIONS_DB` apontando para uma **cópia** do banco e aborta
  antes do build se a variável faltar ou resolver para o `backend\sessions.db`
  real. Dois backends no mesmo SQLite disputam escrita e rodam os mesmos jobs de
  fundo.
- **Arquivos dos cards:** anexos e imagens ficam em `board_attachments-v3` e
  `board_uploads-v3`, ao lado da cópia do banco, e não em `backend\`. Para usar
  outras pastas, defina `BOARD_ATTACHMENTS_ROOT` e `BOARD_UPLOADS_ROOT` antes (com
  um nome que não termine em `-v3`: esses o script recalcula). Um deploy normal no
  mesmo terminal limpa as que terminam em `-v3` e volta às pastas padrão. O script
  mostra as duas em uso. Detalhes abaixo, em "Arquivos dos cards na instância de
  teste".
- **venv:** pula o `pip install`. O `backend\.venv` é o mesmo da produção. Uma
  dependência nova de backend (como o `claude-agent-sdk`, do chat da V3) só entra
  no `.venv` pelo **deploy normal** (`.\deploy.ps1` sem `-V3`, que roda
  `pip install -r requirements.txt`) ou por um `pip install -r requirements.txt`
  manual. Enquanto não entrar, o chat responde `engine_unavailable` e o resto da
  V3 e a V2 funcionam normalmente; o `-V3` testa o import e avisa:
  "O chat da V3 fica indisponível (engine_unavailable) até um deploy normal ou pip
  install -r requirements.txt."
- **push:** a cópia do banco leva junto a tabela `push_subscriptions`, então a
  instância `-V3` **continua enviando push** para os aparelhos inscritos (inclusive
  o aviso de pendência de permissão do chat). O `-V3` avisa. Para não duplicar o
  push da produção, apague as inscrições na cópia antes de subir
  (`DELETE FROM push_subscriptions`).

Com a produção no ar, `-V3` sem `-Port` binda a mesma porta dela (443/80); o
script só **avisa**, não bloqueia. Suba a instância de teste em outras portas:

```powershell
New-Item -ItemType Directory -Force C:/tmp/tn-v3 | Out-Null
# cópia consistente mesmo com a produção gravando (API de backup do SQLite)
backend\.venv\Scripts\python.exe -c "import sqlite3; s=sqlite3.connect('backend/sessions.db'); d=sqlite3.connect('C:/tmp/tn-v3/sessions-v3.db'); s.backup(d)"
$env:SESSIONS_DB = "C:/tmp/tn-v3/sessions-v3.db"
.\deploy.ps1 -V3 -Port 8010 -HookPort 8766
```

`$env:SESSIONS_DB` persiste na sessão do terminal: feche-o (ou rode
`$env:SESSIONS_DB = $null`) antes de voltar a subir a produção nele.
`./deploy.sh --v3` é o equivalente no macOS/Linux, com as mesmas proteções.

### Arquivos dos cards na instância de teste

A cópia do banco lista os anexos da produção, mas as pastas novas começam vazias:
os anexos antigos **não abrem** na instância de teste, e **Ajustes > Board** mostra
um erro no lugar do espaço ocupado enquanto a pasta de um tipo que tem registros no
banco não existir. Para testar com eles, copie as pastas (nunca mova) **antes** da primeira subida:

```powershell
Copy-Item -Recurse backend\board_attachments C:/tmp/tn-v3/board_attachments-v3
Copy-Item -Recurse backend\board_uploads C:/tmp/tn-v3/board_uploads-v3
```

O backend tem uma trava própria, que vale para qualquer forma de subir: se o banco
em uso não é o `backend\sessions.db` e alguma das duas pastas é a padrão, a limpeza
automática não roda e "Excluir agora" é recusado (`unsafe_instance`). A cópia repete
os números dos cards e apagaria os arquivos reais. Uma instalação de verdade com o
banco em outro caminho, portanto, só usa a limpeza se também tiver pastas próprias.

`-V3` e `--v3` param com erro se alguma das duas pastas for a padrão da produção.

A trava só conhece as pastas padrão do próprio checkout. Se a produção usa pastas
personalizadas, ou se a instância sobe de um worktree apontando para as pastas do
checkout principal, nada a reconhece: nesses casos, defina pastas próprias antes de
subir a instância de teste.

### Binário do `claude` no chat

O chat fala com o `claude` instalado na máquina, nunca com o binário embutido no
pacote do SDK. O caminho vem de, nesta ordem: `CHAT_CLI_PATH` (variável do
ambiente do backend), `cmd[0]` do agente e `claude` no `PATH`. Wrappers `.cmd`,
`.bat` e `.ps1` são recusados (aponte para o `claude.exe`). A versão mínima
exigida é a `2.1.333`; a `2.1.317` é a versão em que o desligamento dos conectores
claude.ai foi provado. `CHAT_MIN_CLI_VERSION` só sobe o mínimo. Falhas aparecem como `cli_not_found`,
`cli_invalid` e `cli_version_unsupported`. Inicie o backend de um terminal comum:
se ele herdar `CLAUDECODE` ou `CLAUDE_CODE_CHILD_SESSION` (iniciado de dentro de
uma sessão do Claude Code), o boot avisa que os transcripts podem ficar
desligados.

### Chrome no chat (Claude in Chrome)

Todo chat do Claude com uma pessoa pede à CLI o acesso ao Chrome (`--chrome`),
seja qual for o agente. Quem decide se ele existe ali é a própria CLI; se não
existir, o chat abre normalmente. Automações executadas pelo chat têm toda chamada
ao navegador negada; o executor de automações por terminal não foi verificado.

**Requisitos**

- Agente com login claude.ai (`/login`). Com chave de API, token ou outro
  provedor, a documentação da ferramenta diz que não há suporte.
- Google Chrome com a extensão Claude, conectada à **mesma conta e organização**
  do agente. Cada agente vê só os navegadores da própria conta, e eles podem
  estar em outro computador.
- O mesmo executável do `claude`, na mesma versão, no chat e no terminal. Confira
  se `CHAT_CLI_PATH` ou o comando do agente não apontam para outro.

**Primeira instalação**

1. No terminal, entre com `/login` no perfil do agente.
2. Instale a extensão no Chrome, entre com a mesma conta e reinicie o navegador.
3. Abra um chat novo e peça para listar os navegadores conectados.
4. Digite `/chrome` no chat para ver o estado da conexão.
5. Se nenhum navegador aparecer, confira se a rede ou o proxy bloqueia
   `bridge.claudeusercontent.com`.

**Aprovação.** Com dois ou mais navegadores listados, um cartão pede a escolha
antes de qualquer ação, mesmo em "permitir tudo". Fora desse modo, as ações na
página também pedem cartão. "Permitir o navegador nesta conversa" libera ler,
navegar, clicar, digitar e ler o console e as requisições de rede da página,
**inclusive um clique que envia, compra ou exclui**. JavaScript, envio de arquivo e
GIF continuam pedindo cartão. A liberação acaba se
o navegador mudar, com `/clear`, ou quando o processo do chat termina (por
exemplo, depois de 30 minutos parado), e não vale no modo de planejamento.

**Endereços locais.** Mesmo com essa liberação, abrir um endereço local ou do
próprio TaskNexus pede cartão a cada vez: `localhost`, qualquer IP, nome sem ponto,
`.local`, `.lan`, `.internal`, `.home.arpa`, `.localdomain`, `.home`, `*.ts.net`, o nome da máquina e os hosts
de `CHAT_ALLOWED_HOSTS`, `CHAT_ALLOWED_ORIGINS` e `HOOK_CALLBACK_BASE_URL`. Testar um
app em `localhost` pede, portanto, um cartão por endereço aberto.

**Desligar: `CHAT_CHROME_ENABLED`**

| Valor | Efeito |
|---|---|
| ausente, vazio, `1`, `true`, `on`, `yes` | ligado |
| `0`, `false`, `off`, `no` | desligado |
| qualquer outro | desligado, com aviso no log |

- Instalação inteira: variável do ambiente do backend ou `backend/.env`. É lida na
  subida: reinicie o backend.
- Um agente só: campo "Variáveis de ambiente" do cadastro dele. Vale no próximo
  início do processo do chat; uma conversa já aberta continua como está.
- Desligar em um dos dois lugares basta.
- Desligar o Chrome nas configurações da própria CLI pode não bastar, porque o
  chat pede a conexão explicitamente. Use esta variável.

**Avisos**

- Em "permitir tudo", as ações no navegador rodam sem cartão (só a escolha entre
  dois ou mais continua pedindo). Conversas que já estavam nesse modo ganham o
  Chrome no próximo início.
- Com "Permitir o navegador nesta conversa", o agente ainda pode chegar à tela do
  TaskNexus, ou a outro endereço local, por um link, um redirecionamento ou uma aba
  já aberta, sem cartão. Nela ele pode clicar, ligar "permitir tudo" e aprovar os
  próprios pedidos, por exemplo seguindo uma instrução escrita em uma página. Um nome
  público que aponta para um endereço local também não é percebido. Para reduzir o
  risco, use com o agente um navegador sem o TaskNexus aberto e sem contas sensíveis.
- O TaskNexus não tem login: quem alcança a porta também pode aprovar ações no
  navegador, com as contas que estiverem logadas nele.
- Em um agente com endpoint próprio (`ANTHROPIC_BASE_URL`) e perfil logado, o Chrome
  pode conectar, e o conteúdo das páginas vai para esse endpoint. Se não quiser
  isso, desligue no agente.
- Se o chat não conseguir iniciar com o Chrome, ele tenta de novo sem, e a abertura
  pode demorar até 65 s a mais. O log do backend registra o motivo. Se acontecer
  sempre em um agente, use `CHAT_CHROME_ENABLED=0` nele.
- WSL não é suportado, segundo a documentação da ferramenta. macOS, Linux e o uso
  com dois navegadores na mesma conta ainda não foram verificados no TaskNexus.

### Quem pode falar com o app (`Host` e `Origin`)

O backend não tem login, e o app dá acesso a terminais reais e aprova a execução
de ferramentas no chat. Por isso **toda** requisição HTTP e todo WebSocket
(`/ws/pty`, `/ws/chat`), na porta pública, no `-NoTls`/`-Port` e no canal de
loopback `http://127.0.0.1:8765`, passam por uma guarda única
(`backend/app/request_guard.py`) que confere, **antes de qualquer rota ou
efeito**, o cabeçalho `Host` (e depois o `Origin`). Isso fecha o DNS rebinding: a
página hostil controla `Host` e `Origin` ao mesmo tempo, então só uma lista de
hosts aceitos a barra. Respondem `403` (`host_not_allowed`, `origin_not_allowed`
ou `duplicate_header`); um WebSocket recusado é aceito e fechado na hora, com
`4403` no chat e `1008` no terminal.

Passam sem configurar nada: IP literal (`127.0.0.1`, `[::1]`, o IP da tailnet),
`localhost`, o **nome desta máquina** (`socket.gethostname()`) e qualquer
`*.ts.net` (o nome MagicDNS do certificado do Tailscale). Nenhum outro nome sem
ponto passa. Cliente sem `Origin` (hooks do `claude`, adaptadores MCP, `curl`)
passa se o `Host` for aceito; com `Origin`, ele precisa ter o mesmo `host:porta`
do `Host`. Um `Host` ou `Origin` repetido é recusado. `Origin: null` só é aceito
em `GET`/`HEAD` de `/api/viewer/{id}/f/...` e `/api/artifacts/{id}/f/...` (os
arquivos que o iframe isolado do visualizador carrega, que respondem com
`Access-Control-Allow-Origin: null`). O CORS aberto (`*`) foi removido.

Se o nome curto do MagicDNS for diferente do nome da máquina, ou se o app for
servido sob **outro domínio** (um nome com ponto fora de `ts.net`), liste o host
na variável de ambiente do backend:

- `CHAT_ALLOWED_HOSTS`: hosts aceitos além dos acima, separados por vírgula
  (`tn.exemplo.com,outro.exemplo.com`). Porta e ponto final são ignorados.
- `CHAT_ALLOWED_ORIGINS`: origens completas aceitas, com CORS para elas (por
  exemplo `http://localhost:5173`); o host de cada uma também passa a ser aceito.
  `null` é ignorado.
- `HOOK_CALLBACK_BASE_URL`: o host dessa URL (com ou sem esquema; a porta é
  ignorada) entra sozinho na lista, para os hooks e os adaptadores MCP que chamam
  o backend por um proxy. Se o proxy reescreve o `Host`, use `CHAT_ALLOWED_HOSTS`.

As variáveis são lidas na subida do backend: reinicie depois de mudar.

Servidor de desenvolvimento do Vite (`npm run dev`): funciona sem configurar
nada, porque o `vite.config.js` mantém o `Host` do navegador no proxy de `/api`.
Um checkout antigo do frontend (sem essa linha) em dev contra este backend recebe
`403` nas escritas; use `CHAT_ALLOWED_ORIGINS=http://localhost:5173` ou atualize o
`vite.config.js`.

## Reverter o chat da V3

Use quando for voltar o código para uma versão sem o chat **depois** de o chat ter
sido usado em produção. Sem o passo 2, a V2 antiga veria as conversas do chat como
sessões de terminal sem o histórico que elas têm no chat. Antes de qualquer uso do
chat em produção, basta `git revert` (a coluna `engine` e as tabelas do chat ficam
no banco e são ignoradas pelo código antigo).

1. **Pare o serviço** (o backend precisa estar parado: o script recusa se alguma
   conversa do chat ainda tiver processo vivo).
2. Rode o script **com o código ainda na versão com chat** (ele some com a
   reversão). É só stdlib e roda de qualquer checkout:

   ```powershell
   backend\.venv\Scripts\python.exe backend\scripts\revert_chat_sessions.py --db backend\sessions.db
   ```

   Opções: `--archive <arquivo.json>` (padrão: `<db>.chat-archive-<data>-<pid>.json` ao
   lado do banco; o script nunca sobrescreve um arquivo existente e recusa o próprio
   banco ou seus `-wal`/`-shm` como destino) e `--dry-run` (só mostra as contagens).
   Códigos de saída: `0` feito (ou nada a fazer), `2` recusado por processo de chat
   vivo, `1` erro. O backend grava o próprio PID em `chat_sessions.runtime_owner_pid`
   enquanto uma conversa tem processo e zera ao fechar; é esse PID que o script confere.
   Os arquivos `backend/sessions.db.chat-archive-*` têm texto puro das conversas e estão
   no `.gitignore`: nunca os adicione ao repositório.
3. **Confira as contagens** impressas (`sessions migradas`, `eventos arquivados`, ...)
   e guarde o arquivo de arquivo: ele tem as mensagens e pedidos de permissão que
   saíram do banco. Rodar de novo imprime zeros.
4. Reverta o código (`git revert` do commit do chat, ou volte o checkout).
5. Suba o serviço. As conversas migradas abrem no terminal com `--resume` do
   mesmo id de sessão.

Nunca rode duas versões diferentes do backend no mesmo banco (a instância `-V3`
sempre usa uma cópia). Ao trocar uma conversa entre o chat e o terminal, feche a
sessão num dos lados antes de abri-la no outro.

Para desenvolver com hot reload: `npm run dev` no `frontend` (abre na V3) e, se o
backend não estiver na 8000, `$env:API_PORT = "8010"` antes (variável do shell,
não do `.env`).
