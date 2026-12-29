$ErrorActionPreference = 'Stop'
$HostName = 'com.itmecasey.agy_chrome'
$RegPath = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$HostName"
if (Test-Path $RegPath) {
  Remove-Item -Path $RegPath -Recurse -Force
  Write-Host "Removed registry key: $RegPath"
} else {
  Write-Host "Registry key not found: $RegPath"
}
