# deploy.ps1 — build do frontend + instala deps do backend + sobe o backend
# em primeiro plano.
#
# Uso: .\deploy.ps1              # HTTPS na 443 (cert do Tailscale) + 80 redirecionando
#      .\deploy.ps1 -NoTls       # HTTP puro na 80, sem certificado
#      .\deploy.ps1 -Port 8000   # porta única explícita, sem TLS (o modo antigo)
#      .\deploy.ps1 -HookPort 0  # sem canal de hooks (desliga a notificação)
#      $env:SESSIONS_DB = 'C:/tmp/tn-v3/sessions-v3.db'   # cópia do banco (obrigatória com -V3)
#      .\deploy.ps1 -V3 -Port 8010 -HookPort 8766   # instância paralela de teste
#
# There is a single build: it opens in V3 by default. V2 opens as a fallback when
# V3 fails to load, or in a tab that already had that choice ("Ir para a V3" there).
#
# Equivalente ao deploy.sh (macOS/Linux): builda o frontend e sobe o uvicorn
# em primeiro plano, num terminal que você deixa aberto. Sem supervisão de
# processo (auto-restart) — mesma limitação aceita no Mac. Ctrl+C encerra
# graciosamente (--timeout-graceful-shutdown).
#
# Não precisa de admin: no Windows, portas < 1024 não são privilegiadas como no
# Unix, e as reservas de `netsh http show urlacl` valem só para listeners do
# http.sys (IIS e afins) — o uvicorn usa socket cru, então não colide com elas.
# `tailscale cert`, porém, fala com o tailscaled local e PODE exigir elevação
# dependendo da instalação; se falhar, o script diz exatamente o que fazer.
#
# Pré-requisito: backend\.venv já criado (rode scripts\install-service.ps1
# uma vez antes, ele monta o venv com o Python certo — mesmo sem usar o resto
# daquele script). Este script instala/atualiza as dependências dentro desse
# venv a cada execução (pip install -r requirements.txt), então adicionar
# uma lib nova ao requirements.txt não exige rodar install-service.ps1 de novo.
#
# Exige PowerShell 7+ (pwsh): no Windows PowerShell 5.1,
# $ErrorActionPreference = "Stop" combinado com o pipeline "2>&1 |" abaixo
# transforma qualquer stderr nativo (inclusive logs normais do uvicorn) num
# erro TERMINANTE, matando o processo no primeiro log — sem isso, o script
# simplesmente para de funcionar no meio, com um erro confuso.
#Requires -Version 7

[CmdletBinding()]
param(
    # Desliga TLS: serve HTTP puro, sem certificado e sem listener de redirect.
    [switch]$NoTls,

    # Porta única explícita. Implica -NoTls (uma porta só, sem par 80/443).
    # Existe para reproduzir o comportamento antigo (--port 8000) sem editar o
    # script, e para rodar duas instâncias em paralelo durante um teste.
    [int]$Port = 0,

    # Porta do canal de hooks (listener HTTP só de loopback, dentro do processo
    # do backend). 0 desliga o canal. Ver a seção "Canal de hooks" abaixo.
    [int]$HookPort = 8765,

    # Parallel test instance (the flag name is historical: the build is the same
    # as in a normal deploy, V3 by default with V2 as a fallback). Runs
    # `npm run build:v3` into frontend\dist-v3 (does NOT touch frontend\dist,
    # which production serves live) and serves that dist via FRONTEND_DIST.
    # Requires SESSIONS_DB pointing to a COPY of the database and does not run
    # pip (the .venv is the same one production uses). With production running,
    # also pass -Port 8010 -HookPort 8766.
    [switch]$V3
)

$ErrorActionPreference = "Stop"

$ScriptDir = $PSScriptRoot
$FrontendDir = Join-Path $ScriptDir "frontend"
$BackendDir = Join-Path $ScriptDir "backend"
$LogDir = Join-Path $ScriptDir "logs"
$CertDir = Join-Path $ScriptDir "certs"
$RedirectScript = Join-Path $ScriptDir "scripts\redirect_http_to_https.py"

# -Port explícito ganha de tudo e implica HTTP puro: 443 sem cert não é HTTPS,
# e o par 80/443 só faz sentido junto.
if ($Port -gt 0) { $NoTls = $true }

# -V3 sem -Port binda na porta da produção (443/80): só avisa, não bloqueia.
if ($V3 -and $Port -eq 0) {
    Write-Warning "Instância de teste (-V3) na porta da produção; use -Port 8010 -HookPort 8766 enquanto a produção estiver no ar."
} elseif ($V3 -and $Port -gt 0 -and -not $PSBoundParameters.ContainsKey('HookPort')) {
    Write-Warning "-V3 -Port $Port sem -HookPort: o canal de hooks usa a 8765, que a produção pode estar ocupando. Sugestão: -HookPort 8766."
}

# -V3 nunca abre o sessions.db real: duas instâncias do backend no mesmo
# SQLite disputam escrita e rodam os mesmos jobs de fundo. Checado antes do
# build para falhar rápido. O backend lê SESSIONS_DB relativo a backend\.
if ($V3) {
    $RealDb = [IO.Path]::GetFullPath((Join-Path $BackendDir 'sessions.db'))
    $V3Db = if ($env:SESSIONS_DB) { [IO.Path]::GetFullPath($env:SESSIONS_DB, $BackendDir) } else { $null }
    if (-not $V3Db -or $V3Db -ieq $RealDb) {
        throw @"
-V3 exige SESSIONS_DB apontando para uma CÓPIA do banco, não o backend\sessions.db da produção.
Exemplo (cópia consistente mesmo com a produção no ar):
    New-Item -ItemType Directory -Force C:/tmp/tn-v3 | Out-Null
    backend\.venv\Scripts\python.exe -c "import sqlite3; s=sqlite3.connect('backend/sessions.db'); d=sqlite3.connect('C:/tmp/tn-v3/sessions-v3.db'); s.backup(d)"
    `$env:SESSIONS_DB = 'C:/tmp/tn-v3/sessions-v3.db'
    .\deploy.ps1 -V3 -Port 8010 -HookPort 8766
"@
    }
    if (-not (Test-Path $V3Db)) {
        Write-Warning "SESSIONS_DB=$V3Db não existe: o backend vai criar um banco vazio."
    }
    Write-Host "==> V3 usando o banco $V3Db"
    # backup() copia a tabela push_subscriptions junto: esta instância manda push
    # de verdade para os aparelhos inscritos (inclusive o push de pendência de
    # permissão do chat), em duplicidade com a produção.
    Write-Warning "A cópia do banco mantém push_subscriptions: esta instância -V3 continua enviando push para os aparelhos inscritos. Para evitar, rode DELETE FROM push_subscriptions na cópia antes de subir."
} elseif ($env:SESSIONS_DB) {
    # $env: persiste na sessão do pwsh: um -V3 anterior neste terminal deixaria
    # a produção subir em cima da cópia. Não zera (pode ser intencional).
    Write-Warning "SESSIONS_DB=$($env:SESSIONS_DB) está setado: este deploy vai usar esse banco, não o backend\sessions.db. Se sobrou de um -V3, rode `$env:SESSIONS_DB = `$null e repita."
}

# Card file folders. The copy of the database keeps the card ids, so with the
# production folders the -V3 instance would write into them (and the backend
# refuses to erase anything there). -V3 gets its own folders, next to the copy.
#
# $env: outlives the script in the terminal: a normal deploy after a -V3 must
# drop the "-v3" folders, or production would store attachments in them, and a
# new -V3 must recompute them, because the copy may be somewhere else now.
foreach ($Root in @(
    @{ Name = 'BOARD_ATTACHMENTS_ROOT'; Folder = 'board_attachments' },
    @{ Name = 'BOARD_UPLOADS_ROOT'; Folder = 'board_uploads' }
)) {
    $Current = [Environment]::GetEnvironmentVariable($Root.Name)
    if ($Current -and $Current.TrimEnd('\', '/') -like '*-v3') {
        # Not SetEnvironmentVariable($null): on pwsh 7.5+ that leaves an empty
        # string behind, and the backend would fail to start on it.
        Remove-Item "Env:$($Root.Name)"
        $Current = $null
    }
    if ($V3) {
        if (-not $Current) {
            $Current = Join-Path (Split-Path -Parent $V3Db) "$($Root.Folder)-v3"
            [Environment]::SetEnvironmentVariable($Root.Name, $Current)
        }
        $Current = [IO.Path]::GetFullPath($Current, $BackendDir)
        Write-Host "==> V3 usando $($Root.Name)=$Current"
        if ($Current.TrimEnd('\', '/') -ieq (Join-Path $BackendDir $Root.Folder)) {
            throw "$($Root.Name) aponta para a pasta da produção: esta instância escreveria e apagaria arquivos lá. Rode Remove-Item Env:$($Root.Name) e repita."
        }
    } elseif ($Current) {
        Write-Warning "$($Root.Name)=$Current está setado: este deploy vai usar essa pasta, não a backend\$($Root.Folder)."
    }
}

$BuildScript = if ($V3) { 'build:v3' } else { 'build' }
Write-Host "==> Buildando frontend (npm run $BuildScript)..."
Push-Location $FrontendDir
try {
    npm run $BuildScript
    if ($LASTEXITCODE -ne 0) { throw "npm run $BuildScript falhou (exit $LASTEXITCODE)" }
} finally {
    Pop-Location
}

# Os dois ramos são explícitos de propósito: $env: atribuído no pwsh persiste na
# sessão do terminal depois que o script termina, então um `-V3` anterior
# vazaria FRONTEND_DIST para um deploy seguinte sem a flag.
if ($V3) {
    $env:FRONTEND_DIST = Join-Path $FrontendDir 'dist-v3'
    $LogFile = 'uvicorn-v3.log'
    Write-Host "==> Instância de teste (-V3) — servindo frontend\dist-v3 (abre na V3)"
} else {
    $env:FRONTEND_DIST = $null
    $LogFile = 'uvicorn.log'
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$VenvUvicorn = Join-Path $BackendDir ".venv\Scripts\uvicorn.exe"
$VenvPython = Join-Path $BackendDir ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvUvicorn)) {
    throw "Não achei $VenvUvicorn — rode scripts\install-service.ps1 (como Administrador) uma vez antes, pra criar o venv."
}

# O .venv é o mesmo da produção: um pip install com ela no ar pode trocar uma
# lib embaixo do processo vivo (e no Windows falha em .pyd carregado). Por isso
# -V3 pula o pip: dependências novas (ex.: claude-agent-sdk, do chat da V3)
# entram no .venv no deploy normal (sem -V3) ou num pip install -r
# requirements.txt manual. Enquanto não entrar, o chat da V3 responde
# engine_unavailable e o resto segue normal.
if ($V3) {
    Write-Host "==> Instância de teste (-V3): pulando pip install (o .venv é compartilhado com a produção)"
    & $VenvPython -c "import claude_agent_sdk" *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "O chat da V3 fica indisponível (engine_unavailable) até um deploy normal ou pip install -r requirements.txt."
    }
} else {
    Write-Host "==> Instalando dependências do backend (pip install -r requirements.txt)..."
    & $VenvPython -m pip install -q -r (Join-Path $BackendDir "requirements.txt")
    if ($LASTEXITCODE -ne 0) { throw "pip install falhou (exit $LASTEXITCODE)" }
}

# ---------------------------------------------------------------------------
# Certificado (só no modo TLS)
# ---------------------------------------------------------------------------
# O cert vem do Tailscale, não é auto-assinado: é um Let's Encrypt de verdade
# para <host>.<tailnet>.ts.net, então o Safari do iPad aceita sem aviso de
# segurança — que é o ponto de usar 443 em vez de 8000.
#
# O hostname é lido do próprio tailscaled em vez de hardcoded, para não quebrar
# se a máquina for renomeada no admin console.
#
# --min-validity 720h (30 dias) é o que torna isto idempotente: com um cert
# ainda válido por mais de 30 dias o comando é no-op e não fala com a CA; perto
# do vencimento ele renova sozinho. Sem essa flag, cada deploy bateria na CA.
$UvicornTlsArgs = @()
$CertPath = $null
$KeyPath = $null

if (-not $NoTls) {
    $tsExe = (Get-Command tailscale -ErrorAction SilentlyContinue)?.Source
    if (-not $tsExe) { $tsExe = "C:\Program Files\Tailscale\tailscale.exe" }
    if (-not (Test-Path $tsExe)) {
        throw "TLS pedido mas não achei o tailscale.exe. Rode com -NoTls para servir HTTP na porta 80, ou instale o Tailscale."
    }

    $tsHost = $null
    try {
        $tsJson = & $tsExe status --json 2>$null | ConvertFrom-Json
        # DNSName vem com ponto final (FQDN absoluto); o cert é emitido para o
        # nome sem esse ponto.
        $tsHost = $tsJson.Self.DNSName.TrimEnd('.')
    } catch {
        throw "Não consegui ler o hostname do Tailscale (tailscale status --json). O tailscaled está rodando? Use -NoTls para servir HTTP na 80."
    }
    if (-not $tsHost) {
        throw "tailscale status não trouxe Self.DNSName. Use -NoTls para servir HTTP na 80."
    }

    New-Item -ItemType Directory -Force -Path $CertDir | Out-Null
    $CertPath = Join-Path $CertDir "$tsHost.crt"
    $KeyPath = Join-Path $CertDir "$tsHost.key"

    Write-Host "==> Garantindo certificado para $tsHost (tailscale cert)..."
    # Captura a saída em vez de deixar vazar direto: a mensagem do tailscale é
    # mais precisa que qualquer paráfrase nossa (ex.: "your Tailscale account
    # does not support getting TLS certs" quando a tailnet está com HTTPS
    # Certificates desligado), então ela é reproduzida literalmente no erro.
    $certOut = & $tsExe cert --min-validity 720h --cert-file $CertPath --key-file $KeyPath $tsHost 2>&1
    $certExit = $LASTEXITCODE
    if ($certExit -ne 0 -or -not (Test-Path $CertPath) -or -not (Test-Path $KeyPath)) {
        throw @"
Falhou ao emitir o certificado para $tsHost (exit $certExit).

Saída do tailscale:
    $($certOut -join "`n    ")

Causa mais comum: HTTPS Certificates desligado na tailnet. Habilite em
https://login.tailscale.com/admin/dns (seção "HTTPS Certificates") e rode de
novo. Se já estiver habilitado, tente num terminal como Administrador — no
Windows o `tailscale cert` pode precisar de elevação para gravar no store
local.

Para subir agora sem TLS, na porta 80:
    .\deploy.ps1 -NoTls
"@
    }

    $UvicornTlsArgs = @("--ssl-certfile", $CertPath, "--ssl-keyfile", $KeyPath)
}

# ---------------------------------------------------------------------------
# Portas
# ---------------------------------------------------------------------------
if ($Port -gt 0) {
    $AppPort = $Port
} elseif ($NoTls) {
    $AppPort = 80
} else {
    $AppPort = 443
}
$Scheme = if ($NoTls) { "http" } else { "https" }

# ---------------------------------------------------------------------------
# Canal de hooks (listener de loopback, dentro do processo do backend)
# ---------------------------------------------------------------------------
# O hook Stop do Claude Code e os adaptadores MCP chamam o backend por HTTP em
# 127.0.0.1. Sozinho, o app não serve para isso em produção: em 443 ele exige
# TLS (um `curl http://` não entra) e em qualquer caso a URL do hook não tem
# como adivinhar $AppPort. Por isso o backend sobe um SEGUNDO listener, só de
# loopback, quando HOOK_LOOPBACK_PORT está setada — e é esta linha que liga o
# canal no deploy real. Sem ela o hook segue mirando a 8000, onde não há
# ninguém, que é exatamente o bug que a Fase 0 corrige.
#
# Colidir com $AppPort seria fatal: o listener de loopback binda ANTES do
# servidor principal (roda no startup do lifespan), então ele ficaria com a
# porta e o uvicorn principal morreria com "address already in use".
if ($HookPort -gt 0 -and $HookPort -eq $AppPort) {
    $HookPort = $HookPort + 1
    Write-Warning "A porta do canal de hooks era a mesma do app ($AppPort). Usando $HookPort."
}
if ($HookPort -gt 0) {
    $env:HOOK_LOOPBACK_PORT = "$HookPort"
    Write-Host "==> Canal de hooks em http://127.0.0.1:${HookPort} (somente loopback)"
} else {
    $env:HOOK_LOOPBACK_PORT = $null
    Write-Host "==> Canal de hooks desligado (-HookPort 0) — o hook Stop não vai notificar."
}

# ---------------------------------------------------------------------------
# Listener de redirect na 80 (só quando o app está em 443)
# ---------------------------------------------------------------------------
# Sobe em background porque o uvicorn fica em primeiro plano. Falha aqui NÃO é
# fatal: o app em 443 funciona sem isso — só perde a conveniência de digitar o
# host sem esquema no browser. Por isso é -ErrorAction e aviso, não throw.
$RedirectProc = $null
if (-not $NoTls -and $AppPort -eq 443 -and (Test-Path $RedirectScript)) {
    try {
        $RedirectProc = Start-Process -FilePath $VenvPython `
            -ArgumentList @($RedirectScript, "80", "0.0.0.0") `
            -PassThru -NoNewWindow -ErrorAction Stop
        Start-Sleep -Milliseconds 300
        if ($RedirectProc.HasExited) {
            Write-Warning "Listener de redirect da porta 80 saiu na largada (algo já ocupa a 80?). Segue sem ele — acesse com https:// explícito."
            $RedirectProc = $null
        } else {
            Write-Host "==> Porta 80 redirecionando para https (PID $($RedirectProc.Id))"
        }
    } catch {
        Write-Warning "Não subi o listener de redirect da porta 80: $($_.Exception.Message). Segue sem ele."
        $RedirectProc = $null
    }
}

# ---------------------------------------------------------------------------
# Backend
# ---------------------------------------------------------------------------
Write-Host "==> Subindo backend em ${Scheme}://0.0.0.0:${AppPort} (Ctrl+C para parar) — logs em $LogDir\$LogFile"
if (-not $NoTls) {
    Write-Host "    Acesse por https://$tsHost (cert válido, sem aviso no iPad)"
}
Push-Location $BackendDir
try {
    & $VenvUvicorn app.main:app --host 0.0.0.0 --port $AppPort @UvicornTlsArgs `
        --log-level warning --timeout-graceful-shutdown 5 2>&1 |
        Tee-Object -FilePath (Join-Path $LogDir $LogFile) -Append
} finally {
    Pop-Location
    # O redirect é filho deste script: sem isto ele sobrevive ao Ctrl+C e a
    # porta 80 fica presa até o próximo reboot ou um Stop-Process manual — e o
    # deploy seguinte reclamaria de porta ocupada sem motivo aparente.
    if ($RedirectProc -and -not $RedirectProc.HasExited) {
        Write-Host "==> Encerrando listener de redirect da porta 80 (PID $($RedirectProc.Id))"
        Stop-Process -Id $RedirectProc.Id -Force -ErrorAction SilentlyContinue
    }
}
