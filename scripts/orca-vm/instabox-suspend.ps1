#requires -Version 5
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

. (Join-Path $PSScriptRoot 'instabox-common.ps1')

$state = Read-VmState -ScriptDir $PSScriptRoot
$payload = Read-LifecyclePayload
$ctx = Resolve-LifecycleContext -Payload $payload -State $state
$sandboxId = $ctx.sandboxId

if ([string]::IsNullOrWhiteSpace($sandboxId)) {
  throw 'Missing InstaBox sandboxId (not in lifecycle payload, INSTABOX_SANDBOX_ID, or instabox-state.json).'
}

$info = Invoke-Instabox @('get', $sandboxId, '--json') | ConvertFrom-Json
if ([string]$info.state -eq 'running') {
  Write-VmLog "Suspending sandbox $sandboxId..."
  $null = Invoke-Instabox @('suspend', $sandboxId)
}
else {
  Write-VmLog "Sandbox $sandboxId is already $($info.state)."
}
