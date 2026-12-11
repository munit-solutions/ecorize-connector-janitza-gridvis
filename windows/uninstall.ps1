<#
.SYNOPSIS
Removes the Windows service of the ecorize connector for Janitza GridVis.

.DESCRIPTION
Stops and removes the Windows service "ecorize connector - Janitza GridVis".
The installation folder, with the settings (.env) and logs, is kept.
#>
#Requires -RunAsAdministrator
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$serviceId = 'ecorize-connector-janitza-gridvis'

$service = Get-CimInstance -ClassName Win32_Service -Filter "Name='$serviceId'"
if (-not $service) {
    Write-Host 'The connector is not installed.'
    exit 0
}
$installDir = Split-Path -Parent $service.PathName.Trim('"')

if ($service.State -ne 'Stopped') {
    Write-Host 'Stopping the connector'
    Stop-Service -Name $serviceId
}

Write-Host 'Removing the Windows service'
& (Join-Path $installDir "$serviceId.exe") uninstall
if ($LASTEXITCODE -ne 0) {
    throw "Removing the Windows service failed with exit code $LASTEXITCODE"
}

Write-Host "Removed the connector. To also remove its settings and logs, delete $installDir."
