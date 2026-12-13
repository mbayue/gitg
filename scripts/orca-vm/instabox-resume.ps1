#requires -Version 5
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

. (Join-Path $PSScriptRoot 'instabox-common.ps1')

$state = Read-VmState -ScriptDir $PSScriptRoot
$payload = Read-LifecyclePayload
$ctx = Resolve-LifecycleContext -Payload $payload -State $state
$sandboxId = $ctx.sandboxId
$projectRoot = $ctx.projectRoot

if ([string]::IsNullOrWhiteSpace($sandboxId)) {
  throw 'Missing InstaBox sandboxId (not in lifecycle payload, INSTABOX_SANDBOX_ID, or instabox-state.json).'
}

$null = Ensure-InstaboxRunning -SandboxId $sandboxId
$sshInfo = Prepare-InstaboxSsh -SandboxId $sandboxId -ProjectRoot $projectRoot

[Console]::Out.WriteLine((ConvertTo-SshRecipeJson -SshInfo $sshInfo))
