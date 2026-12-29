param(
  [Parameter(Mandatory = $true)]
  [string]$ExtensionId
)

$ErrorActionPreference = 'Stop'
$HostName = 'com.itmecasey.agy_chrome'
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ManifestPath = Join-Path $ScriptDir "$HostName.json"
$HostBatPath = Join-Path $ScriptDir 'host.bat'

$manifest = @{
  name = $HostName
  description = 'AGY Chrome Bridge Native Messaging Host'
  path = $HostBatPath
  type = 'stdio'
  allowed_origins = @("chrome-extension://$ExtensionId/")
}

$manifest | ConvertTo-Json -Depth 4 | Set-Content -Path $ManifestPath -Encoding UTF8

$RegPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
New-Item -Path $RegPath -Force | Out-Null
Set-ItemProperty -Path $RegPath -Name '(default)' -Value $ManifestPath

Write-Host "Registered Native Messaging Host: $HostName"
Write-Host "  Manifest: $ManifestPath"
Write-Host "  Allowed origin: chrome-extension://$ExtensionId/"
Write-Host "  Registry: $RegPath"
