[CmdletBinding()]
param(
    [ValidateSet('Start', 'Status', 'Stop', 'Migrate')]
    [string]$Action = 'Start'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$local = Join-Path $root '.pg'
$envFile = Join-Path $root '.env'
$cluster = Join-Path $local 'kontur-local-data'
$ownerFile = Join-Path $local 'owner-password.txt'
$appMarker = Join-Path $local 'kontur-app.json'
$dbPort = 55439
$origin = 'http://127.0.0.1:4178'

function Resolve-LocalNode {
    $command = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }

    $candidates = @(
        (Join-Path $env:ProgramFiles 'nodejs/node.exe')
        (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    throw 'Node.js 24.11+ is required. Install Node.js and reopen PowerShell.'
}

function Get-LocalApp {
    if (-not (Test-Path -LiteralPath $appMarker)) { return $null }
    try { $saved = Get-Content -LiteralPath $appMarker -Raw | ConvertFrom-Json }
    catch { return $null }
    if (-not $saved -or -not $saved.PSObject.Properties['id'] -or -not $saved.PSObject.Properties['started']) { return $null }
    $process = Get-Process -Id $saved.id -ErrorAction SilentlyContinue
    if ($process -and $process.ProcessName -eq 'node' -and $process.StartTime.ToUniversalTime().Ticks.ToString() -eq $saved.started) {
        $stopId = if ($saved.PSObject.Properties['stopId']) { $saved.stopId } else { $null }
        return [pscustomobject]@{ Process=$process; StopId=$stopId }
    }
    return $null
}

function Get-LocalHealth {
    try {
        $result = Invoke-RestMethod -Uri ($origin + '/health') -TimeoutSec 2
        if ($result.status -eq 'ok') { return 'ready' }
    } catch {
        # A reachable server returns 503 during exchange warm-up or a database interruption.
        $response = $_.Exception.PSObject.Properties['Response']
        if ($response -and $response.Value -and [int]$response.Value.StatusCode -eq 503) { return 'waiting' }
    }
    return 'unreachable'
}

function Write-LocalStatus([string]$Health) {
    if ($Health -eq 'ready') { Write-Output "Контур запущен. $origin" }
    elseif ($Health -eq 'waiting') { Write-Output "Сервер отвечает. База или рыночные данные пока недоступны. $origin" }
    elseif (Get-LocalApp) { Write-Output 'Процесс работает, сервер пока не отвечает.' }
    else { Write-Output 'Контур не запущен.' }
}

function Test-LocalDatabase {
    $connection = [Net.Sockets.TcpClient]::new()
    try {
        $connection.Connect('127.0.0.1', $dbPort)
        return $true
    } catch { return $false }
    finally { $connection.Dispose() }
}

Push-Location $root
try {
    if ($Action -eq 'Status') {
        Write-LocalStatus (Get-LocalHealth)
        return
    }

    $bundledServer = Get-ChildItem -LiteralPath (Join-Path $local 'node_modules/.pnpm') -Directory -Filter '@embedded-postgres+windows-x64@*' -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if (-not $bundledServer) { throw 'Не найдены локальные бинарники PostgreSQL. Для другого окружения см. README.' }
    $pgBin = Join-Path $bundledServer.FullName 'node_modules/@embedded-postgres/windows-x64/native/bin'
    $pgCtl = Join-Path $pgBin 'pg_ctl.exe'
    $postgres = Join-Path $pgBin 'postgres.exe'
    $node = Resolve-LocalNode

    & $pgCtl status -D '.pg/kontur-local-data' | Out-Null
    $dbRunning = $LASTEXITCODE -eq 0

    if ($Action -eq 'Stop') {
        $app = Get-LocalApp
        if ($app) {
            if ($null -eq $app.StopId) {
                # Older launchers have no graceful shutdown channel.
                Write-Warning 'Запущена прежняя версия без штатной остановки. Применяется прежний способ завершения.'
                Stop-Process -InputObject $app.Process
                if (-not $app.Process.WaitForExit(10000)) { throw 'Прежний процесс ещё работает. База оставлена запущенной.' }
            } else {
                if ($app.StopId -cnotmatch '^[a-f0-9]{32}$') { throw 'Некорректный идентификатор остановки.' }
                $request = Join-Path $local ('kontur-stop-' + $app.StopId)
                [IO.File]::Open($request, [IO.FileMode]::OpenOrCreate).Dispose()
                if (-not $app.Process.WaitForExit(60000)) {
                    throw 'Контур ещё завершает работу. База оставлена запущенной. Повтори команду остановки позже.'
                }
                Remove-Item -LiteralPath $request -ErrorAction SilentlyContinue
            }
        }
        if ($dbRunning) {
            & $pgCtl -D '.pg/kontur-local-data' stop -m fast -w -t 20
            if ($LASTEXITCODE -ne 0) { throw 'Не удалось остановить локальную PostgreSQL' }
        }
        Write-Output 'Локальный стенд остановлен.'
        return
    }

    if (Get-LocalApp) {
        if ($Action -eq 'Migrate') { throw 'Перед миграцией останови локальный скринер.' }
        $health = Get-LocalHealth
        if ($health -ne 'unreachable') { Write-LocalStatus $health; return }
        throw 'Процесс «Контур» запущен, но /health не отвечает. См. .pg/kontur-app.err.log.'
    }
    if ((Get-LocalHealth) -ne 'unreachable') { throw "Адрес $origin уже занят другим экземпляром." }
    if ($Action -eq 'Start' -and -not (Test-Path -LiteralPath 'apps/web/dist/index.html')) { throw 'Собери интерфейс командой pnpm build.' }

    if (-not (Test-Path -LiteralPath $envFile)) {
        if (Test-Path -LiteralPath (Join-Path $cluster 'PG_VERSION')) {
            throw 'Для существующей локальной БД нужен прежний .env. Проверь конфигурацию перед запуском.'
        }
        if ($Action -ne 'Migrate') { throw 'Для первой установки требуется явный запуск с -Action Migrate.' }
        $dbSecret = & $node -p "require('node:crypto').randomBytes(24).toString('hex')"
        $ownerSecret = & $node -p "require('node:crypto').randomBytes(24).toString('base64url')"
        $ownerHash = $ownerSecret | & $node 'apps/server/src/auth/hash.ts'
        if ($LASTEXITCODE -ne 0 -or $ownerHash -notmatch '^argon2id-v1\$') { throw 'Не удалось создать пароль владельца' }

        $passwordInput = Join-Path $local 'kontur-local-init-password.txt'
        [IO.File]::WriteAllText($passwordInput, $dbSecret + [Environment]::NewLine)
        try {
            & (Join-Path $pgBin 'initdb.exe') -D '.pg/kontur-local-data' -U kontur -A scram-sha-256 --pwfile=.pg/kontur-local-init-password.txt --encoding=UTF8 --locale=C
            if ($LASTEXITCODE -ne 0) { throw 'Не удалось инициализировать локальную PostgreSQL' }
            [IO.File]::WriteAllLines($envFile, @(
                'HOST=127.0.0.1'
                'PORT=4178'
                "PUBLIC_ORIGIN=$origin"
                'KONTUR_MODE=live'
                ('DATABASE_URL=postgresql://kontur:{0}@127.0.0.1:{1}/postgres' -f $dbSecret, $dbPort)
                ("OWNER_PASSWORD_HASH='{0}'" -f $ownerHash)
            ))
            [IO.File]::WriteAllText($ownerFile, $ownerSecret)
        } finally {
            Remove-Item -LiteralPath $passwordInput -Force -ErrorAction SilentlyContinue
        }
    }

    $config = Get-Content -LiteralPath $envFile
    if ('HOST=127.0.0.1' -notin $config -or "PUBLIC_ORIGIN=$origin" -notin $config -or 'KONTUR_MODE=live' -notin $config -or
        -not ($config -match '^DATABASE_URL=postgresql://kontur:[a-f0-9]{48}@127\.0\.0\.1:55439/postgres$')) {
        throw 'Существующий .env не совпадает с конфигурацией локального Windows-стенда.'
    }

    if (-not $dbRunning) {
        if (Test-LocalDatabase) { throw "Порт $dbPort уже занят другим экземпляром PostgreSQL." }
        $dbStart = @{
            FilePath=$postgres; ArgumentList=@('-D', '.pg/kontur-local-data', '-h', '127.0.0.1', '-p', "$dbPort", '-c', 'shared_buffers=64MB', '-c', 'max_connections=25')
            WorkingDirectory=$root; WindowStyle='Hidden'; PassThru=$true
            RedirectStandardOutput=(Join-Path $local 'kontur-db.out.log'); RedirectStandardError=(Join-Path $local 'kontur-db.err.log')
        }
        $db = Start-Process @dbStart
        if ($db.HasExited) { throw 'PostgreSQL завершилась при запуске. См. .pg/kontur-db.err.log.' }
    }

    Write-Output 'Ожидаем готовности базы данных. После перезагрузки это может занять до пяти минут.'
    @'
import {Pool} from 'pg';
import {setTimeout} from 'node:timers/promises';
const pool = new Pool({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 1000});
const retryable = ['ECONNREFUSED', 'ECONNRESET', '57P03'];
try {
    const deadline = Date.now() + 300000;
    for (;;) {
        try {
            await pool.query('SELECT 1');
            break;
        } catch (error) {
            if (!retryable.includes(error.code) || Date.now() >= deadline) {
                console.error('PostgreSQL:', error.code ?? error.message);
                process.exitCode = 1;
                break;
            }
            await setTimeout(error.code === '57P03' ? 2000 : 500);
        }
    }
} finally {
    await pool.end();
}
'@ | & $node --env-file=.env --input-type=module -
    if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL не отвечает. См. .pg/kontur-db.err.log.' }

    if ($Action -eq 'Migrate') {
        & $node --env-file=.env apps/server/src/storage/migrate.ts
        if ($LASTEXITCODE -ne 0) { throw 'Миграции не применены' }
        Write-Output 'Миграции применены. Скринер не запускался.'
        return
    }
    $stopId = [Guid]::NewGuid().ToString('N')
    $appStart = @{
        FilePath=$node; ArgumentList=@('--env-file=.env', 'apps/server/src/main.ts', "--local-stop=$stopId"); WorkingDirectory=$root; WindowStyle='Hidden'; PassThru=$true
        RedirectStandardOutput=(Join-Path $local 'kontur-app.out.log'); RedirectStandardError=(Join-Path $local 'kontur-app.err.log')
    }
    $app = Start-Process @appStart
    @{id=$app.Id; stopId=$stopId; started=$app.StartTime.ToUniversalTime().Ticks.ToString()} | ConvertTo-Json -Compress | Set-Content -LiteralPath $appMarker -Encoding utf8
    $startupDeadline = [DateTime]::UtcNow.AddSeconds(60)
    while ([DateTime]::UtcNow -lt $startupDeadline) {
        if ($app.HasExited) { throw 'Контур завершился при запуске. См. .pg/kontur-app.err.log.' }
        $health = Get-LocalHealth
        if ($health -ne 'unreachable') {
            Write-LocalStatus $health
            return
        }
        Start-Sleep -Milliseconds 300
    }
    throw 'Контур не отвечает на /health. См. .pg/kontur-app.err.log.'
} finally {
    Pop-Location
}
