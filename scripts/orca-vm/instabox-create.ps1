#requires -Version 5
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

. (Join-Path $PSScriptRoot 'instabox-common.ps1')

$state = Read-VmState -ScriptDir $PSScriptRoot

$sandboxId = Resolve-VmSetting -EnvName 'INSTABOX_SANDBOX_ID' -State $state -StateKey 'sandboxId'
if ([string]::IsNullOrWhiteSpace($sandboxId)) {
  throw 'Missing InstaBox sandboxId (set INSTABOX_SANDBOX_ID or scripts/orca-vm/instabox-state.json).'
}

$projectRoot = Resolve-VmSetting -EnvName 'INSTABOX_PROJECT_ROOT' -State $state -StateKey 'projectRoot' -Fallback '/data/home/gitg'

$repoUrl = Resolve-VmSetting -EnvName 'ORCA_REPO_URL' -State $null -StateKey ''
if ([string]::IsNullOrWhiteSpace($repoUrl)) {
  $repoUrl = Resolve-VmSetting -EnvName 'INSTABOX_REPO_URL' -State $state -StateKey 'repoUrl'
}
if ([string]::IsNullOrWhiteSpace($repoUrl)) {
  throw 'Missing repository URL (set ORCA_REPO_URL, INSTABOX_REPO_URL, or instabox-state.json repoUrl).'
}

$repoRef = Resolve-VmSetting -EnvName 'ORCA_REPO_REF' -State $null -StateKey ''
if ([string]::IsNullOrWhiteSpace($repoRef)) {
  $repoRef = Resolve-VmSetting -EnvName 'INSTABOX_REPO_REF' -State $state -StateKey 'repoRef' -Fallback 'main'
}

$null = Ensure-InstaboxRunning -SandboxId $sandboxId
$sshInfo = Prepare-InstaboxSsh -SandboxId $sandboxId -ProjectRoot $projectRoot

$sshCmd = Get-Command ssh -ErrorAction SilentlyContinue
if ($null -eq $sshCmd) {
  throw 'OpenSSH client (ssh) was not found on PATH.'
}

$qRoot = ConvertTo-BashSingleQuoted $sshInfo.projectRoot
$qUrl = ConvertTo-BashSingleQuoted $repoUrl
$qRef = ConvertTo-BashSingleQuoted $repoRef

$remoteScript = @"
set -euo pipefail
export GIT_TERMINAL_PROMPT=0
project_root=$qRoot
repo_url=$qUrl
repo_ref=$qRef
git_args=()
if [ -n "`${GH_TOKEN:-}" ]; then
  if command -v gh >/dev/null 2>&1; then
    git_args+=(-c credential.helper= -c 'credential.helper=!gh auth git-credential')
  else
    git_args+=(-c credential.helper= -c 'credential.helper=!f() { echo "username=x-access-token"; echo "password=`${GH_TOKEN}"; }; f')
  fi
fi
if [ ! -d "`$project_root/.git" ]; then
  mkdir -p "`$(dirname "`$project_root")"
  git `${git_args[@]+`"`${git_args[@]}`"} clone "`$repo_url" "`$project_root"
fi
if ! git -C "`$project_root" `${git_args[@]+`"`${git_args[@]}`"} fetch origin "`$repo_ref"; then
  echo "Remote ref '`$repo_ref' not found on origin; falling back to origin HEAD." >&2
  git -C "`$project_root" `${git_args[@]+`"`${git_args[@]}`"} fetch origin HEAD
fi
git -C "`$project_root" checkout -B "`$repo_ref" FETCH_HEAD
"@

$remoteScriptLf = ($remoteScript -replace "`r`n", "`n").Trim()
$remoteInvocation = 'bash -lc ' + (ConvertTo-BashSingleQuoted $remoteScriptLf)

Write-VmLog "Syncing $repoRef into $($sshInfo.projectRoot) on $($sshInfo.label)..."
$sshArgs = @(
  '-n',
  '-p', [string]$sshInfo.port,
  '-i', [string]$sshInfo.identityFile,
  '-o', 'IdentitiesOnly=yes',
  '-o', 'BatchMode=yes',
  '-o', 'StrictHostKeyChecking=yes',
  "$($sshInfo.username)@$($sshInfo.host)",
  $remoteInvocation
)

$sshRes = Invoke-NativeCommand -FilePath $sshCmd.Source -Arguments $sshArgs
$safeOut = (Protect-LogText $sshRes.Stdout).Trim()
if (-not [string]::IsNullOrWhiteSpace($safeOut)) {
  Write-VmLog $safeOut
}
$safeErr = (Protect-LogText $sshRes.Stderr).Trim()
if (-not [string]::IsNullOrWhiteSpace($safeErr)) {
  Write-VmLog $safeErr
}
if ($sshRes.ExitCode -ne 0) {
  throw "Remote repository sync over SSH failed with exit code $($sshRes.ExitCode)."
}

[Console]::Out.WriteLine((ConvertTo-SshRecipeJson -SshInfo $sshInfo))
