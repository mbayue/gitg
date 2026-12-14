#requires -Version 5
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

. (Join-Path $PSScriptRoot 'instabox-common.ps1')

$state = Read-VmState -ScriptDir $PSScriptRoot
$payload = Read-LifecyclePayload
$ctx = Resolve-LifecycleContext -Payload $payload -State $state
$sandboxId = $ctx.sandboxId

if ([string]::IsNullOrWhiteSpace($sandboxId)) {
  throw 'Missing InstaBox sandboxId (not in INSTABOX_SANDBOX_ID, instabox-state.json, or the lifecycle payload).'
}

$info = Invoke-Instabox @('get', $sandboxId, '--json') | ConvertFrom-Json
switch ([string]$info.state) {
  'running' {
    Write-VmLog "Suspending sandbox $sandboxId..."
    $null = Invoke-Instabox @('suspend', $sandboxId)
  }
  { $_ -in @('suspended', 'stopped') } {
    Write-VmLog "Sandbox $sandboxId is already $($info.state)."
  }
  default {
    throw "Sandbox $sandboxId is in unexpected state '$($info.state)'."
  }
}
