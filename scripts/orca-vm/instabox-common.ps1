#requires -Version 5
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

# Prefix of the lifecycle target label; the rest is the real InstaBox sandbox id.
$script:InstaboxLabelPrefix = 'instabox:'

function Write-VmLog {
  param([string]$Message)
  [Console]::Error.WriteLine("[instabox] $Message")
}

function Protect-LogText {
  param([string]$Text)
  if ([string]::IsNullOrEmpty($Text)) {
    return ''
  }
  $redacted = $Text
  $redacted = [regex]::Replace($redacted, 'ibk_[A-Za-z0-9_-]+', 'ibk_<REDACTED>')
  $redacted = [regex]::Replace($redacted, 'github_pat_[A-Za-z0-9_]+', 'github_pat_<REDACTED>')
  $redacted = [regex]::Replace($redacted, 'gh[pousr]_[A-Za-z0-9_]+', 'gh_<REDACTED>')
  $redacted = [regex]::Replace($redacted, '(?i)(Authorization\s*:\s*Bearer\s+)\S+', '$1<REDACTED>')
  $redacted = [regex]::Replace($redacted, '(?i)(x-access-token:)[^@\s]+', '$1<REDACTED>')
  return $redacted
}

function Read-VmState {
  param([string]$ScriptDir)
  $statePath = Join-Path $ScriptDir 'instabox-state.json'
  if (-not (Test-Path -LiteralPath $statePath)) {
    return $null
  }
  $raw = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8
  if ([string]::IsNullOrWhiteSpace($raw)) {
    return $null
  }
  return ($raw | ConvertFrom-Json)
}

function Resolve-VmSetting {
  param(
    [string]$EnvName,
    [object]$State,
    [string]$StateKey,
    [string]$Fallback = ''
  )
  if (-not [string]::IsNullOrWhiteSpace($EnvName)) {
    $envVal = [Environment]::GetEnvironmentVariable($EnvName)
    if (-not [string]::IsNullOrWhiteSpace($envVal)) {
      return $envVal.Trim()
    }
  }
  if ($null -ne $State -and -not [string]::IsNullOrWhiteSpace($StateKey)) {
    $prop = $State.PSObject.Properties[$StateKey]
    if ($null -ne $prop -and $null -ne $prop.Value) {
      $stateVal = [string]$prop.Value
      if (-not [string]::IsNullOrWhiteSpace($stateVal)) {
        return $stateVal.Trim()
      }
    }
  }
  return $Fallback
}

function Read-LifecyclePayload {
  if (-not [Console]::IsInputRedirected) {
    return $null
  }
  $raw = [Console]::In.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($raw)) {
    return $null
  }
  return ($raw.Trim() | ConvertFrom-Json)
}

function Resolve-LifecycleContext {
  param(
    [object]$Payload,
    [object]$State
  )

  $payloadLabelId = ''
  $payloadUsername = ''
  $payloadProjectRoot = ''
  if ($null -ne $Payload -and $null -ne $Payload.PSObject.Properties['recipeResult']) {
    $rr = $Payload.recipeResult
    if ($null -ne $rr -and $null -ne $rr.PSObject.Properties['connection'] -and $null -ne $rr.connection) {
      if ($null -ne $rr.connection.PSObject.Properties['projectRoot']) {
        $payloadProjectRoot = [string]$rr.connection.projectRoot
      }
      if ($null -ne $rr.connection.PSObject.Properties['target'] -and $null -ne $rr.connection.target) {
        $target = $rr.connection.target
        if ($null -ne $target.PSObject.Properties['label']) {
          $label = ([string]$target.label).Trim()
          if ($label.StartsWith($script:InstaboxLabelPrefix)) {
            $payloadLabelId = $label.Substring($script:InstaboxLabelPrefix.Length)
          }
        }
        if ($null -ne $target.PSObject.Properties['username']) {
          $payloadUsername = [string]$target.username
        }
      }
    }
  }

  # Prefer the saved sandbox id, then the id that create/resume wrote into the
  # target label. The SSH username is only a last resort: it is the login user
  # from `instabox ssh-config`, which is not always the sandbox id.
  $sandboxId = Resolve-VmSetting -EnvName 'INSTABOX_SANDBOX_ID' -State $State -StateKey 'sandboxId'
  if ([string]::IsNullOrWhiteSpace($sandboxId) -and -not [string]::IsNullOrWhiteSpace($payloadLabelId)) {
    $sandboxId = $payloadLabelId.Trim()
  }
  if ([string]::IsNullOrWhiteSpace($sandboxId) -and -not [string]::IsNullOrWhiteSpace($payloadUsername)) {
    $sandboxId = $payloadUsername.Trim()
  }

  $projectRoot = if (-not [string]::IsNullOrWhiteSpace($payloadProjectRoot)) {
    $payloadProjectRoot.Trim()
  }
  else {
    Resolve-VmSetting -EnvName 'INSTABOX_PROJECT_ROOT' -State $State -StateKey 'projectRoot' -Fallback '/data/home/gitg'
  }

  return [ordered]@{
    sandboxId   = $sandboxId
    projectRoot = $projectRoot
  }
}

function ConvertTo-Win32Arg {
  param(
    [string]$Arg,
    [switch]$AlwaysQuote
  )
  if ($null -eq $Arg -or $Arg -eq '') {
    return '""'
  }
  if (-not $AlwaysQuote -and $Arg -notmatch '[\s"]') {
    return $Arg
  }
  $sb = New-Object System.Text.StringBuilder
  $null = $sb.Append([char]'"')
  $backslashes = 0
  for ($i = 0; $i -lt $Arg.Length; $i++) {
    $ch = $Arg[$i]
    if ($ch -eq [char]'\') {
      $backslashes++
    }
    elseif ($ch -eq [char]'"') {
      $null = $sb.Append([char]'\', ($backslashes * 2 + 1))
      $null = $sb.Append([char]'"')
      $backslashes = 0
    }
    else {
      if ($backslashes -gt 0) {
        $null = $sb.Append([char]'\', $backslashes)
        $backslashes = 0
      }
      $null = $sb.Append($ch)
    }
  }
  if ($backslashes -gt 0) {
    $null = $sb.Append([char]'\', ($backslashes * 2))
  }
  $null = $sb.Append([char]'"')
  return $sb.ToString()
}

# cmd.exe metacharacters, caret-escaped on the cmd path (same set as cross-spawn).
$script:CmdMetaCharsPattern = '([()\][%!^"`<>&|;, *?])'

function ConvertTo-CmdArg {
  param(
    [string]$Arg,
    [switch]$IsCommand
  )
  # The command itself only needs its metacharacters escaped. Every argument is
  # always quoted with Win32 rules first, then every cmd metacharacter (quotes
  # included) gets a caret, so cmd never enters a quoted state and treats
  # & | < > ^ % as literal text instead of operators or variable references.
  $text = if ($IsCommand) { [string]$Arg } else { ConvertTo-Win32Arg -Arg $Arg -AlwaysQuote }
  return [regex]::Replace($text, $script:CmdMetaCharsPattern, '^$1')
}

function Invoke-NativeCommand {
  param(
    [Parameter(Mandatory)][string]$FilePath,
    [string[]]$Arguments = @()
  )

  $resolvedFile = $FilePath
  $resolvedArgs = @($Arguments)
  $ext = [System.IO.Path]::GetExtension($FilePath)

  $useCmdLine = $false
  $cmdLine = ''

  if ($ext -match '^\.(cmd|bat)$') {
    $comspec = if ($env:ComSpec) { $env:ComSpec } else { 'cmd.exe' }
    $inner = @(ConvertTo-CmdArg -Arg $FilePath -IsCommand) + @($resolvedArgs | ForEach-Object { ConvertTo-CmdArg -Arg $_ })
    $resolvedFile = $comspec
    $useCmdLine = $true
    $cmdLine = '/d /s /c "' + ($inner -join ' ') + '"'
  }
  elseif ($ext -eq '.ps1') {
    $psCmd = Get-Command pwsh -ErrorAction SilentlyContinue
    if (-not $psCmd) {
      $psCmd = Get-Command powershell.exe -ErrorAction SilentlyContinue
    }
    $resolvedFile = $psCmd.Source
    $resolvedArgs = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $FilePath) + $resolvedArgs
  }

  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $resolvedFile
  $psi.Arguments = if ($useCmdLine) { $cmdLine } else { ($resolvedArgs | ForEach-Object { ConvertTo-Win32Arg $_ }) -join ' ' }
  $psi.UseShellExecute = $false
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $psi.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $psi.StandardErrorEncoding = [System.Text.UTF8Encoding]::new($false)

  $proc = New-Object System.Diagnostics.Process
  $proc.StartInfo = $psi
  try {
    $null = $proc.Start()
    $stderrTask = $proc.StandardError.ReadToEndAsync()
    $stdout = $proc.StandardOutput.ReadToEnd()
    $proc.WaitForExit()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    return [pscustomobject]@{
      ExitCode = $proc.ExitCode
      Stdout   = $stdout
      Stderr   = $stderr
    }
  }
  finally {
    if ($null -ne $proc) {
      $proc.Dispose()
    }
  }
}

function Invoke-Instabox {
  param([Parameter(Mandatory)][string[]]$Arguments)

  $instaboxCmd = Get-Command instabox -ErrorAction SilentlyContinue
  if ($null -eq $instaboxCmd) {
    # No npx fallback: `npx -y instabox@latest` would run unreviewed code that
    # handles SSH identity keys. Require a deliberately installed CLI instead.
    throw 'The instabox CLI was not found on PATH. Install it first (for example: npm install -g instabox), then retry.'
  }
  $execFile = $instaboxCmd.Source
  $execArgs = @($Arguments)

  $res = Invoke-NativeCommand -FilePath $execFile -Arguments $execArgs
  $subcmd = if ($Arguments.Count -gt 0) { $Arguments[0] } else { 'unknown' }
  if ($res.ExitCode -ne 0) {
    $safeErr = (Protect-LogText $res.Stderr).Trim()
    if (-not [string]::IsNullOrWhiteSpace($safeErr)) {
      Write-VmLog "instabox $subcmd stderr: $safeErr"
    }
    $safeOut = (Protect-LogText $res.Stdout).Trim()
    if (-not [string]::IsNullOrWhiteSpace($safeOut)) {
      Write-VmLog "instabox $subcmd stdout: $safeOut"
    }
    throw "instabox $subcmd failed with exit code $($res.ExitCode)."
  }

  return $res.Stdout
}

function Ensure-InstaboxRunning {
  param([Parameter(Mandatory)][string]$SandboxId)

  $info = Invoke-Instabox @('get', $SandboxId, '--json') | ConvertFrom-Json
  switch ([string]$info.state) {
    'running' {
      Write-VmLog "Sandbox $SandboxId is already running."
      return $info
    }
    'suspended' {
      Write-VmLog "Resuming sandbox $SandboxId..."
      $null = Invoke-Instabox @('resume', $SandboxId)
      return (Invoke-Instabox @('get', $SandboxId, '--json') | ConvertFrom-Json)
    }
    'stopped' {
      Write-VmLog "Starting sandbox $SandboxId..."
      $null = Invoke-Instabox @('start', $SandboxId)
      return (Invoke-Instabox @('get', $SandboxId, '--json') | ConvertFrom-Json)
    }
    default {
      throw "Sandbox $SandboxId is in unexpected state '$($info.state)'."
    }
  }
}

function Sync-InstaboxKnownHosts {
  param([Parameter(Mandatory)][string]$InstaboxSshDir)

  $srcPath = Join-Path $InstaboxSshDir 'known_hosts'
  if (-not (Test-Path -LiteralPath $srcPath)) {
    throw "Missing trusted InstaBox known_hosts file at '$srcPath'."
  }

  $srcLines = @([System.IO.File]::ReadAllLines($srcPath) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  if ($srcLines.Count -eq 0) {
    throw "InstaBox known_hosts file at '$srcPath' is empty."
  }

  $userSshDir = Join-Path $env:USERPROFILE '.ssh'
  if (-not (Test-Path -LiteralPath $userSshDir)) {
    $null = [System.IO.Directory]::CreateDirectory($userSshDir)
  }

  $destPath = Join-Path $userSshDir 'known_hosts'
  $existing = New-Object 'System.Collections.Generic.List[string]'
  $existingSet = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::Ordinal)
  if (Test-Path -LiteralPath $destPath) {
    foreach ($line in [System.IO.File]::ReadAllLines($destPath)) {
      $null = $existing.Add($line)
      $trimmed = $line.Trim()
      if (-not [string]::IsNullOrEmpty($trimmed)) {
        $null = $existingSet.Add($trimmed)
      }
    }
  }

  $changed = $false
  foreach ($line in $srcLines) {
    $trimmed = $line.Trim()
    if (-not $existingSet.Contains($trimmed)) {
      $null = $existing.Add($trimmed)
      $null = $existingSet.Add($trimmed)
      $changed = $true
    }
  }

  if ($changed) {
    $content = ($existing -join "`n") + "`n"
    [System.IO.File]::WriteAllText($destPath, $content, [System.Text.UTF8Encoding]::new($false))
    Write-VmLog "Synced trusted InstaBox CA entries into $destPath."
  }
}

function Ensure-PerBoxIdentityFile {
  param(
    [Parameter(Mandatory)][string]$SourceKeyPath,
    [Parameter(Mandatory)][string]$CertFilePath,
    [Parameter(Mandatory)][string]$SandboxId
  )

  if (-not (Test-Path -LiteralPath $SourceKeyPath)) {
    throw "InstaBox SSH identity key missing at '$SourceKeyPath'."
  }
  if (-not (Test-Path -LiteralPath $CertFilePath)) {
    throw "InstaBox SSH certificate missing at '$CertFilePath'."
  }

  $certDir = Split-Path -Parent $CertFilePath
  $aliasPath = Join-Path $certDir $SandboxId
  $needsCopy = (-not (Test-Path -LiteralPath $aliasPath)) -or (
    (Get-Item -LiteralPath $aliasPath).Length -eq 0
  ) -or (
    (Get-Item -LiteralPath $SourceKeyPath).LastWriteTimeUtc -gt (Get-Item -LiteralPath $aliasPath).LastWriteTimeUtc
  )

  if ($needsCopy) {
    # Write a temp file in the same directory, apply the source key's ACL
    # before any key bytes land in it (so the key is never readable under the
    # directory's inherited permissions), then move it over the alias. A
    # failure leaves no empty or half-written alias for the staleness check
    # to accept on the next run.
    $tempPath = "$aliasPath.tmp-$PID"
    try {
      [System.IO.File]::WriteAllBytes($tempPath, [byte[]]::new(0))
      $acl = Get-Acl -LiteralPath $SourceKeyPath
      $null = Set-Acl -LiteralPath $tempPath -AclObject $acl
      [System.IO.File]::WriteAllBytes($tempPath, [System.IO.File]::ReadAllBytes($SourceKeyPath))
      Move-Item -LiteralPath $tempPath -Destination $aliasPath -Force
    } finally {
      if (Test-Path -LiteralPath $tempPath) { Remove-Item -LiteralPath $tempPath -Force }
    }
  }

  return $aliasPath
}

function Prepare-InstaboxSsh {
  param(
    [Parameter(Mandatory)][string]$SandboxId,
    [Parameter(Mandatory)][string]$ProjectRoot
  )

  $cfg = Invoke-Instabox @('ssh-config', $SandboxId, '--json') | ConvertFrom-Json
  if (-not [string]::IsNullOrWhiteSpace([string]$cfg.certificateError)) {
    throw "InstaBox SSH certificate error for '$SandboxId': $($cfg.certificateError)"
  }
  if ([string]::IsNullOrWhiteSpace([string]$cfg.certificateFile) -or -not (Test-Path -LiteralPath ([string]$cfg.certificateFile))) {
    throw "InstaBox SSH certificate file was not generated for '$SandboxId'."
  }

  $sourceKey = Join-Path $env:USERPROFILE '.config\instabox\ssh\id_ed25519'
  $configText = [string]$cfg.config
  if ($configText -match '(?m)^\s*IdentityFile\s+(.+?)\s*$') {
    $parsedKey = $matches[1].Trim().Trim('"')
    if (-not [string]::IsNullOrWhiteSpace($parsedKey)) {
      $sourceKey = $parsedKey
    }
  }

  Sync-InstaboxKnownHosts -InstaboxSshDir (Split-Path -Parent $sourceKey)

  # The id is joined into a local key path and written into the target label.
  $sandboxIdFromCfg = [string]$cfg.id
  if ($sandboxIdFromCfg -notmatch '^[A-Za-z0-9_-]+$') {
    throw "instabox ssh-config for '$SandboxId' returned a missing or unsafe sandbox id."
  }
  $identityAlias = Ensure-PerBoxIdentityFile -SourceKeyPath $sourceKey -CertFilePath ([string]$cfg.certificateFile) -SandboxId $sandboxIdFromCfg

  # The label carries the real sandbox id so resume and suspend can read it back
  # from the lifecycle payload.
  $label = "$($script:InstaboxLabelPrefix)$sandboxIdFromCfg"

  return [ordered]@{
    sandboxId    = $sandboxIdFromCfg
    label        = $label
    host         = [string]$cfg.hostName
    port         = [int]$cfg.port
    username     = [string]$cfg.user
    identityFile = $identityAlias
    projectRoot  = $ProjectRoot
  }
}

function ConvertTo-SshRecipeJson {
  param([Parameter(Mandatory)][System.Collections.IDictionary]$SshInfo)

  $obj = [ordered]@{
    schemaVersion = 1
    connection    = [ordered]@{
      type        = 'ssh'
      projectRoot = [string]$SshInfo.projectRoot
      target      = [ordered]@{
        label          = [string]$SshInfo.label
        host           = [string]$SshInfo.host
        port           = [int]$SshInfo.port
        username       = [string]$SshInfo.username
        identityFile   = [string]$SshInfo.identityFile
        identitiesOnly = $true
      }
    }
  }
  return ($obj | ConvertTo-Json -Compress -Depth 6)
}

function ConvertTo-BashSingleQuoted {
  param([string]$Value)
  if ($null -eq $Value) {
    return "''"
  }
  return "'" + ($Value.Replace("'", "'\''")) + "'"
}
