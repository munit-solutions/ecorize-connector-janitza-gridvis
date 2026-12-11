<#
.SYNOPSIS
Installs or updates the ecorize connector for Janitza GridVis as a Windows service.

.DESCRIPTION
Copies the connector from the folder of this script to
ecorize\connector-janitza-gridvis in Program Files and starts the Windows
service "ecorize connector - Janitza GridVis". If the service already exists,
it is stopped, updated and started again. Its settings (.env) and logs are kept.

On the first installation, the script creates the settings file .env and stops,
so its values can be filled in. Run the script again afterwards.
#>
#Requires -RunAsAdministrator
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$serviceId = 'ecorize-connector-janitza-gridvis'
# This script runs the wrapper in this folder as administrator and Windows starts
# it as SYSTEM, so only administrators may change the folder, as in Program Files.
# ProgramW6432 is the 64-bit Program Files in 32-bit PowerShell as well, where
# ProgramFiles is Program Files (x86)
$InstallDir = Join-Path $env:ProgramW6432 'ecorize\connector-janitza-gridvis'
# Well-known SIDs, so the names don't depend on the language of Windows
$localService = '*S-1-5-19'
$administrators = '*S-1-5-32-544'
$system = '*S-1-5-18'

function Invoke-Native {
    param([string]$FilePath, [string[]]$Arguments)

    # Only stdout is captured: in Windows PowerShell, redirecting the stderr of
    # a program turns its lines into errors, which $ErrorActionPreference stops on
    $output = & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        $output | Write-Host
        throw "'$FilePath $Arguments' failed with exit code $LASTEXITCODE"
    }
}

$service = Get-CimInstance -ClassName Win32_Service -Filter "Name='$serviceId'"
if ($service) {
    $serviceDir = Split-Path -Parent $service.PathName.Trim('"')
    if ($serviceDir -ine $InstallDir) {
        throw "The connector runs from $serviceDir. Remove it with uninstall.ps1 in that folder, which keeps its settings (.env) and logs there. Copy .env and the logs folder to $InstallDir to keep them, then run this script again."
    }
}
$envFile = Join-Path $InstallDir '.env'
$logs = Join-Path $InstallDir 'logs'

if ($service -and $service.State -ne 'Stopped') {
    Write-Host 'Stopping the connector'
    Stop-Service -Name $serviceId
}

$source = [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\')
if ($source -ine $InstallDir) {
    Write-Host "Copying the connector to $InstallDir"
    New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
    # Remove the previous version first, so none of its files are left behind
    foreach ($folder in 'app', 'node', 'licenses') {
        $path = Join-Path $InstallDir $folder
        if (Test-Path $path) {
            Remove-Item -Recurse -Force -Path $path
        }
    }
    Get-ChildItem -Force -Path $source |
        Where-Object { $_.Name -notin '.env', 'logs' } |
        Copy-Item -Destination $InstallDir -Recurse -Force
}

# The service runs as LocalService, which only needs to read the connector,
# read its settings and write its logs
Invoke-Native icacls @($InstallDir, '/grant', "${localService}:(OI)(CI)RX")
New-Item -ItemType Directory -Force -Path $logs | Out-Null
Invoke-Native icacls @($logs, '/grant', "${localService}:(OI)(CI)M")

$isNewEnvFile = -not (Test-Path $envFile)
if ($isNewEnvFile) {
    Copy-Item -Path (Join-Path $InstallDir '.env.example') -Destination $envFile
}
# The settings contain the API key and the GridVis password
Invoke-Native icacls @($envFile, '/inheritance:r', '/grant:r', "${administrators}:F", "${system}:F", "${localService}:R")
if ($isNewEnvFile) {
    Write-Host ''
    Write-Host "Fill in the settings in $envFile and run this script again."
    exit 0
}

if (-not $service) {
    Write-Host 'Registering the Windows service'
    Invoke-Native (Join-Path $InstallDir "$serviceId.exe") @('install')
}

Write-Host 'Starting the connector'
Start-Service -Name $serviceId
# The connector checks its settings and connections right after starting
Start-Sleep -Seconds 15

foreach ($stream in 'out', 'err') {
    $log = Join-Path $logs "$serviceId.$stream.log"
    if (Test-Path $log) {
        Write-Host ''
        Write-Host "Last lines of $log"
        Get-Content -Encoding UTF8 -Tail 10 -Path $log | Write-Host
    }
}
Write-Host ''

if ((Get-Service -Name $serviceId).Status -ne 'Running') {
    throw "The connector stopped right after starting. The logs in $logs show why."
}

$version = (Get-Content -Raw -Path (Join-Path $InstallDir 'app\package.json') | ConvertFrom-Json).version
Write-Host "The connector $version is running. Check in ecorize that it is connected."
