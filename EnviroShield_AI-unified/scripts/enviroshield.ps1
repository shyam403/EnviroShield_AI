#requires -Version 5.1
<#
.SYNOPSIS
  EnviroShield AI one-command local setup, startup, status, stop, test,
  coverage and performance runner for Windows 11.

.DESCRIPTION
  Usage (from the project root):
    .\scripts\enviroshield.ps1 setup
    .\scripts\enviroshield.ps1 up
    .\scripts\enviroshield.ps1 status
    .\scripts\enviroshield.ps1 down
    .\scripts\enviroshield.ps1 test
    .\scripts\enviroshield.ps1 coverage
    .\scripts\enviroshield.ps1 perf

  Optional:
    .\scripts\enviroshield.ps1 up -WithRenode
    .\scripts\enviroshield.ps1 up -BackendPort 3001 -RiskPort 8010 -FrontendPort 8080

  Services started by "up" are tracked in .run\*.json (PID + process start
  time + command fragment). "down" stops only processes started by this script.
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Command = "status",

    [switch]$WithRenode,

    [int]$BackendPort = 0,
    [int]$RiskPort = 0,
    [int]$FrontendPort = 0
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Root = Split-Path -Parent $ScriptDir
$BackendDir = Join-Path $Root "backend"
$FrontendDir = Join-Path $Root "frontend"
$RiskDir = Join-Path $Root "risk-engine"
$RenodeDir = Join-Path $Root "renode"
$LogsDir = Join-Path $Root "logs"
$RunDir = Join-Path $Root ".run"
$EvidenceDir = Join-Path $Root "NFR-evidence"

if (-not (Test-Path $LogsDir)) { New-Item -ItemType Directory -Path $LogsDir | Out-Null }
if (-not (Test-Path $RunDir)) { New-Item -ItemType Directory -Path $RunDir | Out-Null }

function Write-Step([string]$Message) { Write-Host "[enviroshield] $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "  OK   $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message) { Write-Host "  WARN $Message" -ForegroundColor Yellow }
function Write-Err2([string]$Message) { Write-Host "  FAIL $Message" -ForegroundColor Red }

function Read-EnvFile([string]$Path) {
    $map = @{}
    if (Test-Path $Path) {
        foreach ($line in Get-Content -Path $Path -ErrorAction SilentlyContinue) {
            $trimmed = $line.Trim()
            if (-not $trimmed -or $trimmed.StartsWith("#")) { continue }
            $idx = $trimmed.IndexOf("=")
            if ($idx -gt 0) {
                $key = $trimmed.Substring(0, $idx).Trim()
                $value = $trimmed.Substring($idx + 1).Trim()
                $map[$key] = $value
            }
        }
    }
    return $map
}

function Get-ProjectEnv {
    $backendEnv = Read-EnvFile (Join-Path $BackendDir ".env")
    $frontendEnv = Read-EnvFile (Join-Path $FrontendDir ".env")
    return @{ Backend = $backendEnv; Frontend = $frontendEnv }
}

$projectEnv = Get-ProjectEnv

if ($BackendPort -le 0) {
    if ($projectEnv.Backend.ContainsKey("PORT") -and $projectEnv.Backend["PORT"] -match '^\d+$') {
        $BackendPort = [int]$projectEnv.Backend["PORT"]
    } else {
        $BackendPort = 3001
    }
}
if ($RiskPort -le 0) { $RiskPort = 8010 }
if ($FrontendPort -le 0) { $FrontendPort = 8080 }

$RiskVenvPython = Join-Path $RiskDir ".venv\Scripts\python.exe"

function Find-CommandPath([string]$Name) {
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    return $null
}

function Find-Python {
    foreach ($candidate in @("python", "python3", "py")) {
        $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
        if ($cmd) {
            try {
                if ($candidate -eq "py") {
                    $out = & py -3 -c "import sys; print(str(sys.version_info[0]) + '.' + str(sys.version_info[1]))" 2>$null
                } else {
                    $out = & $candidate -c "import sys; print(str(sys.version_info[0]) + '.' + str(sys.version_info[1]))" 2>$null
                }
                if ($LASTEXITCODE -eq 0 -and $out) {
                    return @{ Exe = $cmd.Source; Version = ($out | Select-Object -First 1).Trim() }
                }
            } catch {
                # try next candidate
            }
        }
    }
    return $null
}

function Assert-Prerequisites {
    $node = Find-CommandPath "node"
    $npm = Find-CommandPath "npm.cmd"
    if (-not $npm) { $npm = Find-CommandPath "npm" }
    $python = Find-Python
    $problems = @()

    if (-not $node) {
        $problems += "Node.js was not found. Install Node.js 22.18 or newer from https://nodejs.org and reopen the terminal."
    } else {
        $nodeVersion = (& node --version).Trim()
        $match = [regex]::Match($nodeVersion, '^v?(\d+)\.(\d+)')
        if ($match.Success) {
            $major = [int]$match.Groups[1].Value
            $minor = [int]$match.Groups[2].Value
            if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 18)) {
                $problems += "Node.js $nodeVersion is too old. Node.js 22.18 or newer is required (frontend tests strip TypeScript directly)."
            } else {
                Write-Ok "Node.js $nodeVersion ($node)"
            }
        }
    }

    if (-not $npm) {
        $problems += "npm was not found. Reinstall Node.js with npm included."
    } else {
        $npmVersion = (& $npm --version).Trim()
        Write-Ok "npm $npmVersion"
    }

    if (-not $python) {
        $problems += "Python 3 was not found. Install Python 3.10 or newer from https://www.python.org/downloads/ and enable 'Add python.exe to PATH'."
    } else {
        $parts = $python.Version.Split('.')
        $pyMajor = [int]$parts[0]
        $pyMinor = [int]$parts[1]
        if ($pyMajor -lt 3 -or ($pyMajor -eq 3 -and $pyMinor -lt 10)) {
            $problems += "Python $($python.Version) is too old. Python 3.10 or newer is required for the Risk Engine."
        } else {
            Write-Ok "Python $($python.Version) ($($python.Exe))"
        }
    }

    $requiredPaths = @(
        (Join-Path $Root "README.md"),
        (Join-Path $BackendDir "server.js"),
        (Join-Path $BackendDir "package-lock.json"),
        (Join-Path $FrontendDir "package-lock.json"),
        (Join-Path $RiskDir "requirements.txt"),
        (Join-Path $RiskDir "risk_engine\api.py"),
        (Join-Path $RiskDir "model\flood_risk_model.joblib"),
        (Join-Path $Root "shared\flood_telemetry_contract.json"),
        (Join-Path $Root "supabase\migrations\20261219120000_flood_only_platform.sql"),
        (Join-Path $Root "supabase\migrations\20261219150000_phase2_r1_r2_complete.sql")
    )
    foreach ($p in $requiredPaths) {
        if (-not (Test-Path $p)) { $problems += "Required project file is missing: $p" }
    }

    if ($problems.Count -gt 0) {
        Write-Err2 "Prerequisite check failed:"
        foreach ($p in $problems) { Write-Host "  - $p" -ForegroundColor Red }
        throw "Prerequisites are not satisfied."
    }

    return @{ Node = $node; Npm = $npm; Python = $python }
}

function Invoke-Native([string]$Exe, [string[]]$Arguments, [string]$WorkingDirectory) {
    Push-Location $WorkingDirectory
    $previousErrorAction = $ErrorActionPreference
    try {
        # Windows PowerShell 5.1 can turn native stderr lines into terminating
        # errors when ErrorActionPreference is Stop. Keep native output non-fatal
        # and rely on the real exit code below.
        $ErrorActionPreference = "Continue"
        $global:LASTEXITCODE = 0
        & $Exe @Arguments 2>&1 | ForEach-Object { Write-Host "    $_" }
        $exitCode = $LASTEXITCODE
        return [int]$exitCode
    } finally {
        $ErrorActionPreference = $previousErrorAction
        Pop-Location
    }
}

function Copy-TemplateIfMissing([string]$Template, [string]$Target, [string]$Label) {
    if (Test-Path $Target) {
        Write-Ok "$Label already exists (not overwritten): $Target"
        return
    }
    if (-not (Test-Path $Template)) {
        Write-Warn2 "$Label template missing: $Template"
        return
    }
    $lines = Get-Content -Path $Template
    if ($lines -and $lines[0].Trim() -eq "[TEMPLATE]") {
        $lines = $lines | Select-Object -Skip 1
    }
    Set-Content -Path $Target -Value $lines -Encoding UTF8
    Write-Ok "Created $Label from template (blank credentials): $Target"
}

function Invoke-Setup {
    param([switch]$Force, [switch]$Quick)
    Write-Step "Checking prerequisites and project files"
    $tools = Assert-Prerequisites

    Write-Step "Checking local environment files"
    Copy-TemplateIfMissing (Join-Path $Root ".env.example") (Join-Path $BackendDir ".env") "backend/.env"
    Copy-TemplateIfMissing (Join-Path $FrontendDir ".env.example") (Join-Path $FrontendDir ".env") "frontend/.env"
    if ($WithRenode) {
        Copy-TemplateIfMissing (Join-Path $RenodeDir ".env.example") (Join-Path $RenodeDir ".env") "renode/.env"
    }

    if ($Force) {
        Write-Step "Stopping managed services before dependency reinstall"
        foreach ($name in @("frontend", "backend", "risk-engine")) {
            $state = Read-ServiceState $name
            if ($state -and (Test-ServiceStateAlive $state)) {
                Stop-ManagedService $name
            }
        }
    }

    $backendModules = Join-Path $BackendDir "node_modules"
    if ($Force -or -not (Test-Path $backendModules)) {
        Write-Step "Installing backend dependencies from package-lock.json (npm ci)"
        $code = Invoke-Native $tools.Npm @("ci", "--no-audit", "--no-fund") $BackendDir
        if ($code -ne 0) { throw "Backend npm ci failed with exit code $code" }
        Write-Ok "Backend dependencies installed"
    } else {
        Write-Ok "Backend node_modules already present (use 'setup' to reinstall from lockfile)"
    }

    $frontendModules = Join-Path $FrontendDir "node_modules"
    if ($Force -or -not (Test-Path $frontendModules)) {
        Write-Step "Installing frontend dependencies from package-lock.json (npm ci)"
        $code = Invoke-Native $tools.Npm @("ci", "--no-audit", "--no-fund") $FrontendDir
        if ($code -ne 0) { throw "Frontend npm ci failed with exit code $code" }
        Write-Ok "Frontend dependencies installed"
    } else {
        Write-Ok "Frontend node_modules already present (use 'setup' to reinstall from lockfile)"
    }

    $venvExists = Test-Path $RiskVenvPython
    if (-not $venvExists) {
        Write-Step "Creating Python virtual environment in risk-engine/.venv"
        $code = Invoke-Native $tools.Python.Exe @("-m", "venv", ".venv") $RiskDir
        if ($code -ne 0) { throw "Creating risk-engine virtual environment failed (exit $code)" }
        Write-Ok "Created risk-engine/.venv"
    } else {
        Write-Ok "risk-engine/.venv already exists"
    }

    $venvMarker = Join-Path $RunDir "risk-deps.installed"
    if ($Force -or -not $venvExists -or -not (Test-Path $venvMarker)) {
        Write-Step "Installing Risk Engine dependencies from requirements files"
        $code = Invoke-Native $RiskVenvPython @("-m", "pip", "install", "--disable-pip-version-check", "-r", "requirements.txt") $RiskDir
        if ($code -ne 0) { throw "Risk Engine pip install failed with exit code $code" }
        $devReq = Join-Path $RiskDir "requirements-dev.txt"
        if (Test-Path $devReq) {
            $codeDev = Invoke-Native $RiskVenvPython @("-m", "pip", "install", "--disable-pip-version-check", "-r", "requirements-dev.txt") $RiskDir
            if ($codeDev -ne 0) { throw "Risk Engine dev pip install failed with exit code $codeDev" }
        }
        Set-Content -Path $venvMarker -Value (Get-Date).ToString("o") -Encoding UTF8
        Write-Ok "Risk Engine dependencies installed"
    } else {
        Write-Ok "Risk Engine dependencies already installed (use 'setup' to reinstall)"
    }

    Write-Step "Local configuration status"
    Show-ConfigStatus
}

function Show-ConfigStatus {
    $envs = Get-ProjectEnv
    $backendUrl = $envs.Backend["SUPABASE_URL"]
    $backendKey = $envs.Backend["SUPABASE_SERVICE_ROLE_KEY"]
    if (-not $backendKey) { $backendKey = $envs.Backend["SUPABASE_SECRET_KEY"] }
    $frontendUrl = $envs.Frontend["VITE_SUPABASE_URL"]
    $frontendKey = $envs.Frontend["VITE_SUPABASE_PUBLISHABLE_KEY"]

    if ($backendUrl -and $backendKey) {
        Write-Ok "Backend Supabase configuration: present (cloud persistence configured; never printed)"
    } else {
        Write-Warn2 "Backend Supabase configuration is missing. Local SQLite telemetry works; cloud persistence and R4 auth/audit need SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in backend/.env."
    }
    if ($frontendUrl -and $frontendKey) {
        Write-Ok "Frontend Supabase configuration: present (publishable key only)"
    } else {
        Write-Warn2 "Frontend Supabase configuration is missing. Sign-in and Realtime need VITE_SUPABASE_URL + VITE_SUPABASE_PUBLISHABLE_KEY in frontend/.env. No demo accounts are created or bypassed."
    }
    Write-Host "  Supabase migrations: apply supabase/migrations/*.sql manually (including 20261219120000 and 20261219150000). Migrations are never applied automatically."
}

function Get-PortOwner([int]$Port) {
    try {
        $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($conn) {
            $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
            $name = "unknown"
            if ($proc) { $name = $proc.ProcessName }
            return @{ Pid = $conn.OwningProcess; Name = $name }
        }
    } catch {
        return $null
    }
    return $null
}

function Test-HttpOk([string]$Url, [int]$TimeoutSec = 2) {
    try {
        $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec -Method Get
        if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400) { return $true }
        return $false
    } catch {
        return $false
    }
}

function Get-HttpStatus([string]$Url, [int]$TimeoutSec = 2) {
    try {
        $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec $TimeoutSec -Method Get
        return "HTTP $($resp.StatusCode)"
    } catch {
        if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
            return "HTTP $([int]$_.Exception.Response.StatusCode)"
        }
        return "unreachable"
    }
}

function Get-ProcessInfo([int]$ProcessId) {
    try {
        return Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
    } catch {
        return $null
    }
}

function Get-StatePath([string]$Name) { return (Join-Path $RunDir "$Name.json") }

function Save-ServiceState([string]$Name, $Process, [string]$Match, [int]$Port, [string]$Url) {
    $proc = Get-Process -Id $Process.Id -ErrorAction SilentlyContinue
    $ticks = 0
    if ($proc) { $ticks = $proc.StartTime.ToUniversalTime().Ticks }
    $state = @{
        name = $Name
        pid = $Process.Id
        start_ticks = $ticks
        match = $Match
        port = $Port
        url = $Url
        started_at = (Get-Date).ToUniversalTime().ToString("o")
    }
    $state | ConvertTo-Json | Set-Content -Path (Get-StatePath $Name) -Encoding UTF8
}

function Read-ServiceState([string]$Name) {
    $path = Get-StatePath $Name
    if (-not (Test-Path $path)) { return $null }
    try {
        return (Get-Content -Path $path -Raw | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Test-ServiceStateAlive($State) {
    if (-not $State) { return $false }
    $proc = Get-Process -Id ([int]$State.pid) -ErrorAction SilentlyContinue
    if (-not $proc) { return $false }
    try {
        $ticks = $proc.StartTime.ToUniversalTime().Ticks
        if ($State.start_ticks -and ([int64]$State.start_ticks -ne [int64]$ticks)) { return $false }
    } catch {
        return $false
    }
    $info = Get-ProcessInfo ([int]$State.pid)
    if ($info -and $State.match) {
        $cmdline = [string]$info.CommandLine
        if ($cmdline -and ($cmdline -notmatch [regex]::Escape([string]$State.match))) {
            return $false
        }
    }
    return $true
}

function Wait-ForHealth([string]$Url, [string]$Name, [string]$LogBase, [int]$TimeoutSec = 45) {
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-HttpOk $Url 2) { return $true }
        Start-Sleep -Milliseconds 350
    }
    Write-Err2 "$Name did not become healthy at $Url within $TimeoutSec seconds."
    foreach ($log in @("$LogBase.out.log", "$LogBase.err.log")) {
        if (Test-Path $log) {
            $tail = Get-Content -Path $log -Tail 15 -ErrorAction SilentlyContinue
            if ($tail) {
                Write-Host "--- $log (last lines) ---" -ForegroundColor DarkYellow
                $tail | ForEach-Object { Write-Host "  $_" }
            }
        }
    }
    return $false
}

function Start-ManagedService([string]$Name, [string]$FilePath, [string[]]$Arguments, [string]$WorkingDirectory, [string]$Match, [int]$Port, [string]$HealthUrl, [hashtable]$EnvOverrides = @{}) {
    $existing = Read-ServiceState $Name
    if ($existing -and (Test-ServiceStateAlive $existing)) {
        if (Test-HttpOk $HealthUrl 3) {
            Write-Ok "$Name is already running (PID $($existing.pid)) at $HealthUrl"
            return $true
        }
        Write-Warn2 "$Name state exists (PID $($existing.pid)) but health check failed. Run 'down' first."
        return $false
    }
    if ($existing) {
        Write-Warn2 "Removing stale state for $Name (process is no longer running)."
        Remove-Item -Path (Get-StatePath $Name) -Force -ErrorAction SilentlyContinue
    }

    $owner = Get-PortOwner $Port
    if ($owner) {
        Write-Err2 "Port $Port needed by $Name is already in use by PID $($owner.Pid) ($($owner.Name)). Stop that process or choose another port."
        return $false
    }

    $logBase = Join-Path $LogsDir $Name
    $outLog = "$logBase.out.log"
    $errLog = "$logBase.err.log"
    $savedEnv = @{}
    foreach ($key in $EnvOverrides.Keys) {
        $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key, "Process")
        [Environment]::SetEnvironmentVariable($key, [string]$EnvOverrides[$key], "Process")
    }
    try {
        $proc = Start-Process -FilePath $FilePath -ArgumentList $Arguments -WorkingDirectory $WorkingDirectory -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru -WindowStyle Hidden
    } finally {
        foreach ($key in $savedEnv.Keys) {
            [Environment]::SetEnvironmentVariable($key, $savedEnv[$key], "Process")
        }
    }
    Save-ServiceState $Name $proc $Match $Port $HealthUrl
    Write-Step "Started $Name (PID $($proc.Id)), logs: $outLog and $errLog"
    if (-not (Wait-ForHealth $HealthUrl $Name $logBase 45)) {
        Stop-ManagedService $Name
        return $false
    }
    Write-Ok "$Name healthy at $HealthUrl"
    return $true
}

function Stop-ManagedService([string]$Name) {
    $state = Read-ServiceState $Name
    if (-not $state) {
        Write-Host "  $Name : not started by this script (no state file)"
        return
    }
    if (-not (Test-ServiceStateAlive $state)) {
        Write-Host "  $Name : process is not running (removing stale state)"
        Remove-Item -Path (Get-StatePath $Name) -Force -ErrorAction SilentlyContinue
        return
    }
    $pidToStop = [int]$state.pid
    $null = & taskkill.exe /PID $pidToStop /T /F 2>&1
    Start-Sleep -Milliseconds 250
    if (Test-ServiceStateAlive $state) {
        Write-Warn2 "$Name process $pidToStop is still running; manual check required."
    } else {
        Write-Ok "Stopped $Name (PID $pidToStop and its child processes)"
        Remove-Item -Path (Get-StatePath $Name) -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-Up {
    Invoke-Setup -Quick

    $riskHealth = "http://127.0.0.1:$RiskPort/api/health"
    $backendHealth = "http://127.0.0.1:$BackendPort/api/health"
    $frontendUrl = "http://127.0.0.1:$FrontendPort/"

    Write-Step "Starting East Godavari Risk Engine"
    $riskOk = Start-ManagedService "risk-engine" $RiskVenvPython @("-m", "uvicorn", "risk_engine.api:app", "--host", "127.0.0.1", "--port", "$RiskPort") $RiskDir "uvicorn" $RiskPort $riskHealth
    if (-not $riskOk) { throw "Risk Engine failed to start." }

    Write-Step "Starting Node backend"
    $nodeExe = Find-CommandPath "node"
    $backendOk = Start-ManagedService "backend" $nodeExe @("server.js") $BackendDir "server.js" $BackendPort $backendHealth @{ PORT = "$BackendPort" }
    if (-not $backendOk) {
        Stop-ManagedService "risk-engine"
        throw "Backend failed to start."
    }

    Write-Step "Starting frontend (Vite)"
    $npmExe = Find-CommandPath "npm.cmd"
    if (-not $npmExe) { $npmExe = Find-CommandPath "npm" }
    $cmdExe = Join-Path $env:SystemRoot "System32\cmd.exe"
    $npmArgs = "/c `"$npmExe`" run dev -- --host 127.0.0.1 --port $FrontendPort"
    $frontendOk = Start-ManagedService "frontend" $cmdExe @($npmArgs) $FrontendDir "npm" $FrontendPort $frontendUrl
    if (-not $frontendOk) {
        Stop-ManagedService "backend"
        Stop-ManagedService "risk-engine"
        throw "Frontend failed to start."
    }

    if ($WithRenode) {
        Write-Step "Optional Renode mode requested"
        $renodeExe = Find-CommandPath "renode"
        $firmware = Join-Path $Root "firmware\build\zephyr\zephyr.elf"
        if (-not $renodeExe -or -not (Test-Path $firmware)) {
            Write-Warn2 "Renode or firmware ELF not found (Renode: '$renodeExe'; ELF: '$firmware'). Skipping optional Renode; the app stack keeps running."
        } else {
            $python = Find-Python
            if ($python) {
                $bridgeOk = Start-ManagedService "bridge" $python.Exe @("serial_bridge.py") $RenodeDir "serial_bridge.py" 3002 "http://127.0.0.1:3002/health"
                if (-not $bridgeOk) { Write-Warn2 "Serial bridge did not report healthy; Renode can still start." }
            }
            $renodeOk = Start-ManagedService "renode" $renodeExe @("--disable-gui", "-P", "0", "enviroshield.resc") $RenodeDir "enviroshield.resc" 12345 "http://127.0.0.1:12345/"
            if (-not $renodeOk) { Write-Warn2 "Renode started but its health URL is not HTTP; check logs/renode*.log." }
        }
    }

    Write-Host ""
    Write-Step "EnviroShield local stack is up"
    Write-Host "  Frontend:    $frontendUrl"
    Write-Host "  Backend:     http://127.0.0.1:$BackendPort/api/health"
    Write-Host "  Risk Engine: $riskHealth"
    Write-Host "  Logs:        $LogsDir"
    Write-Host "  Stop with:   .\scripts\enviroshield.ps1 down"
    Write-Host ""
    Show-ConfigStatus
}

function Show-Status {
    Write-Step "EnviroShield service status"
    $services = @(
        @{ Name = "risk-engine"; Url = "http://127.0.0.1:$RiskPort/api/health"; Port = $RiskPort },
        @{ Name = "backend"; Url = "http://127.0.0.1:$BackendPort/api/health"; Port = $BackendPort },
        @{ Name = "frontend"; Url = "http://127.0.0.1:$FrontendPort/"; Port = $FrontendPort },
        @{ Name = "bridge"; Url = "http://127.0.0.1:3002/health"; Port = 3002 },
        @{ Name = "renode"; Url = "http://127.0.0.1:12345/"; Port = 12345 }
    )
    $allPrimaryHealthy = $true
    foreach ($svc in $services) {
        $state = Read-ServiceState $svc.Name
        if ($state) {
            $alive = Test-ServiceStateAlive $state
            $http = Get-HttpStatus $svc.Url 2
            if ($alive) {
                Write-Host ("  {0,-12} PID {1,-7} managed, process alive, health: {2}" -f $svc.Name, $state.pid, $http)
            } else {
                Write-Host ("  {0,-12} PID {1,-7} stale state, process not running" -f $svc.Name, $state.pid)
            }
        } else {
            $owner = Get-PortOwner $svc.Port
            if ($owner) {
                Write-Host ("  {0,-12} not managed by script; port {1} in use by PID {2} ({3}), health: {4}" -f $svc.Name, $svc.Port, $owner.Pid, $owner.Name, (Get-HttpStatus $svc.Url 2))
            } else {
                Write-Host ("  {0,-12} not running" -f $svc.Name)
                if ($svc.Name -in @("risk-engine", "backend", "frontend")) { $allPrimaryHealthy = $false }
            }
        }
    }
    Show-ConfigStatus
    if (-not $allPrimaryHealthy) {
        Write-Warn2 "One or more primary services are not running. Run '.\scripts\enviroshield.ps1 up'."
    }
}

function Invoke-Down {
    Write-Step "Stopping services started by this script"
    foreach ($name in @("renode", "bridge", "frontend", "backend", "risk-engine")) {
        Stop-ManagedService $name
    }
    Write-Ok "Done. Unrelated processes were not touched."
}

function Invoke-Check([string]$Name, [string]$Exe, [string[]]$Arguments, [string]$WorkingDirectory) {
    Write-Step "RUN $Name"
    $code = Invoke-Native -Exe $Exe -Arguments $Arguments -WorkingDirectory $WorkingDirectory
    if ($code -eq 0) { Write-Ok "$Name passed (exit 0)" } else { Write-Err2 "$Name failed (exit $code)" }
    return @{ Name = $Name; ExitCode = $code }
}

function Invoke-Tests {
    Write-Step "Running the full automated test suite"
    $npmExe = Find-CommandPath "npm.cmd"
    if (-not $npmExe) { $npmExe = Find-CommandPath "npm" }
    $nodeExe = Find-CommandPath "node"
    $results = @()

    $results += Invoke-Check "backend unit/integration tests" $npmExe @("test") $BackendDir
    $results += Invoke-Check "NFR-3 main-flow integration test" $npmExe @("run", "test:integration") $BackendDir
    $results += Invoke-Check "Risk Engine pytest" $RiskVenvPython @("-m", "pytest", "tests", "-q") $RiskDir
    $results += Invoke-Check "frontend unit tests" $npmExe @("test") $FrontendDir
    $tsc = Join-Path $FrontendDir "node_modules\.bin\tsc.cmd"
    if (Test-Path $tsc) {
        $results += Invoke-Check "frontend TypeScript check" $tsc @("--noEmit") $FrontendDir
    } else {
        $results += @{ Name = "frontend TypeScript check"; ExitCode = 1 }
        Write-Err2 "frontend node_modules/.bin/tsc.cmd not found. Run setup."
    }
    $results += Invoke-Check "NFR-1 alert SLA test" $nodeExe @("scripts\alert-sla-test.mjs") $Root

    Write-Host ""
    Write-Step "Test summary"
    $failed = 0
    foreach ($r in $results) {
        $status = "PASS"
        if ($r.ExitCode -ne 0) { $status = "FAIL"; $failed += 1 }
        Write-Host ("  {0,-38} {1} (exit {2})" -f $r.Name, $status, $r.ExitCode)
    }
    if ($failed -gt 0) { throw "$failed test command(s) failed." }
    Write-Ok "All test commands passed."
}

function Invoke-Coverage {
    Write-Step "Generating automated coverage reports"
    $npmExe = Find-CommandPath "npm.cmd"
    if (-not $npmExe) { $npmExe = Find-CommandPath "npm" }
    $results = @()

    $results += Invoke-Check "backend coverage (c8, threshold 60% lines, HTML in backend/coverage)" $npmExe @("run", "coverage") $BackendDir
    $results += Invoke-Check "Risk Engine coverage (pytest-cov, threshold 60%, HTML in risk-engine/coverage/html)" $RiskVenvPython @("-m", "pytest", "tests", "-q", "--cov=risk_engine", "--cov-report=term-missing", "--cov-report=html:coverage/html", "--cov-fail-under=60") $RiskDir

    Write-Host ""
    Write-Step "Coverage summary"
    $failed = 0
    foreach ($r in $results) {
        $status = "PASS"
        if ($r.ExitCode -ne 0) { $status = "FAIL"; $failed += 1 }
        Write-Host ("  {0,-52} {1} (exit {2})" -f $r.Name, $status, $r.ExitCode)
    }
    if ($failed -gt 0) { throw "$failed coverage command(s) failed." }
    Write-Ok "Coverage thresholds passed. HTML reports: backend/coverage and risk-engine/coverage/html."
}

function Invoke-Perf {
    $nodeExe = Find-CommandPath "node"
    Write-Step "Running reproducible performance test (self-contained local fixtures, no public API load)"
    $code = Invoke-Native $nodeExe @("scripts\perf-test.mjs") $Root
    if ($code -ne 0) { throw "Performance test failed acceptance thresholds (exit $code)." }
    Write-Ok "Performance test completed. Results: NFR-evidence/performance-results.json and NFR-PERFORMANCE-REPORT.md"
}

function Show-Usage {
    Write-Host "EnviroShield AI one-command setup (Windows 11 PowerShell)"
    Write-Host ""
    Write-Host "  .\scripts\enviroshield.ps1 setup      Check prerequisites, install dependencies from lockfiles, create missing .env files"
    Write-Host "  .\scripts\enviroshield.ps1 up         Setup if needed and start Risk Engine, backend and frontend"
    Write-Host "  .\scripts\enviroshield.ps1 status     Show managed processes, health checks and Supabase config status"
    Write-Host "  .\scripts\enviroshield.ps1 down       Stop only processes started by this script"
    Write-Host "  .\scripts\enviroshield.ps1 test       Run backend, Risk Engine, frontend, TypeScript, integration and SLA tests"
    Write-Host "  .\scripts\enviroshield.ps1 coverage   Generate backend and Risk Engine coverage with enforced 60% line threshold"
    Write-Host "  .\scripts\enviroshield.ps1 perf       Run the reproducible performance test and write reports"
    Write-Host ""
    Write-Host "Optional: up -WithRenode (starts Renode + serial bridge only when the toolchain and firmware ELF exist)."
}

try {
    $cmdLower = $Command.ToLowerInvariant()
    switch ($cmdLower) {
        "setup"    { Invoke-Setup -Force }
        "up"       { Invoke-Up }
        "status"   { Show-Status }
        "down"     { Invoke-Down }
        "test"     { Invoke-Tests }
        "coverage" { Invoke-Coverage }
        "perf"     { Invoke-Perf }
        "help"     { Show-Usage }
        "-h"       { Show-Usage }
        "--help"   { Show-Usage }
        default    { Show-Usage; exit 1 }
    }
} catch {
    Write-Err2 $_.Exception.Message
    exit 1
}
