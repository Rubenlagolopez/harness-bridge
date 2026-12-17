# Smoke-test a standalone harness-bridge binary on Windows (PowerShell 5+).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\smoke-binary.ps1 -Binary <path> [-RepoRoot <path>]
# Mirrors the core checks of scripts/smoke-binary.sh (version, list/list --json,
# detect, convert + report + secret handling, exit codes, cwd autoload guard).
# Validated on Linux with the mcr.microsoft.com/powershell image and in CI on windows-latest.
param(
  [Parameter(Mandatory = $true)]
  [string]$Binary,
  [string]$RepoRoot = (Get-Location).Path
)

$ErrorActionPreference = 'Stop'

function Fail {
  param([string]$Message)
  throw "smoke FAIL: $Message"
}

if (-not [System.IO.Path]::IsPathRooted($Binary)) {
  $Binary = Join-Path (Get-Location).Path $Binary
}
if (-not (Test-Path -LiteralPath $Binary -PathType Leaf)) {
  Fail "binary not found: $Binary"
}
if (-not (Test-Path -LiteralPath $RepoRoot -PathType Container)) {
  Fail "repo root is not a directory: $RepoRoot"
}
$RepoRoot = (Resolve-Path -LiteralPath $RepoRoot).Path
$pkgPath = Join-Path $RepoRoot 'package.json'
$fixture = Join-Path (Join-Path (Join-Path $RepoRoot 'test') 'fixtures') 'claude-code'
if (-not (Test-Path -LiteralPath $pkgPath -PathType Leaf) -or -not (Test-Path -LiteralPath $fixture -PathType Container)) {
  Fail "repo root looks wrong (missing package.json or test\fixtures\claude-code): $RepoRoot"
}

$secrets = @(
  'super-secret-env-value',
  'super-secret-header-token',
  'hook-secret-token',
  'sse-secret-key'
)

function Assert-NoSecrets {
  param([string]$Label, [string]$Text)
  foreach ($secret in $secrets) {
    if ($Text.IndexOf($secret, [System.StringComparison]::Ordinal) -ge 0) {
      Fail "$Label contains secret sentinel: $secret"
    }
  }
}

function Invoke-Hb {
  param([string[]]$Arguments, [string]$WorkingDirectory = '')
  $oldEap = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $pushed = $false
  try {
    if ($WorkingDirectory -ne '') {
      Push-Location -LiteralPath $WorkingDirectory
      $pushed = $true
    }
    $output = & $Binary @Arguments 2>&1
    $code = $LASTEXITCODE
  } finally {
    if ($pushed) {
      Pop-Location
    }
    $ErrorActionPreference = $oldEap
  }
  $text = ''
  if ($null -ne $output) {
    $text = (($output | ForEach-Object { $_.ToString() }) -join "`n")
  }
  return [pscustomobject]@{
    ExitCode = $code
    Output = $text
  }
}

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('hb-smoke-' + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $tmp -Force | Out-Null

$failed = $false
try {
  # a. --version equals package.json version
  $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
  $expectedVersion = [string]$pkg.version
  if ([string]::IsNullOrWhiteSpace($expectedVersion)) {
    Fail "could not read version from package.json"
  }
  $r = Invoke-Hb -Arguments @('--version')
  if ($r.ExitCode -ne 0) {
    Fail "--version exited with code $($r.ExitCode)"
  }
  $actualVersion = $r.Output.Trim()
  if ($actualVersion -ne $expectedVersion) {
    Fail "--version printed '$actualVersion', expected '$expectedVersion'"
  }

  # b. list + list --json
  $r = Invoke-Hb -Arguments @('list')
  if ($r.ExitCode -ne 0) {
    Fail "list exited with code $($r.ExitCode)"
  }
  foreach ($id in @('claude-code', 'opencode', 'cursor', 'aider')) {
    if ($r.Output.IndexOf($id, [System.StringComparison]::Ordinal) -lt 0) {
      Fail "list output missing $id"
    }
  }
  $r = Invoke-Hb -Arguments @('list', '--json')
  if ($r.ExitCode -ne 0) {
    Fail "list --json exited with code $($r.ExitCode)"
  }
  $jsonText = $r.Output.Trim()
  if (-not ($jsonText.StartsWith('[') -or $jsonText.StartsWith('{'))) {
    Fail "list --json does not start with '[' or '{'"
  }
  if ($jsonText.IndexOf('"id": "claude-code"', [System.StringComparison]::Ordinal) -lt 0) {
    Fail 'list --json missing claude-code entry'
  }
  $null = $jsonText | ConvertFrom-Json

  # c. detect on the fixture
  $r = Invoke-Hb -Arguments @('detect', $fixture)
  if ($r.ExitCode -ne 0) {
    Fail "detect exited with code $($r.ExitCode)"
  }
  if ($r.Output.IndexOf('claude-code', [System.StringComparison]::Ordinal) -lt 0) {
    Fail "detect output does not mention claude-code"
  }

  # e. convert claude-code -> cursor with --report
  $outCursor = Join-Path $tmp 'out-cursor'
  $report = Join-Path $tmp 'report.md'
  $r = Invoke-Hb -Arguments @(
    'convert', '--from', 'claude-code', '--to', 'cursor',
    '--src', $fixture, '--out', $outCursor, '--report', $report
  )
  if ($r.ExitCode -ne 0) {
    Fail "convert claude-code -> cursor exited with code $($r.ExitCode): $($r.Output)"
  }
  $cursorDir = Join-Path $outCursor '.cursor'
  $mcpPath = Join-Path $cursorDir 'mcp.json'
  $files = @(
    (Join-Path $outCursor 'AGENTS.md'),
    (Join-Path (Join-Path $cursorDir 'rules') 'api.mdc'),
    $mcpPath
  )
  foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
      Fail "converted file missing: $file"
    }
    if ((Get-Item -LiteralPath $file).Length -le 0) {
      Fail "converted file is empty: $file"
    }
  }
  $reportText = Get-Content -LiteralPath $report -Raw
  if ($reportText.IndexOf('Loss report', [System.StringComparison]::Ordinal) -lt 0) {
    Fail "report is missing 'Loss report'"
  }
  Assert-NoSecrets 'report' $reportText
  $mcpText = Get-Content -LiteralPath $mcpPath -Raw
  if ($mcpText.IndexOf('super-secret-header-token', [System.StringComparison]::Ordinal) -lt 0) {
    Fail '.cursor/mcp.json did not receive the MCP header secret'
  }

  # g. exit codes: missing src -> 1; unknown target/source -> 2
  $outNever = Join-Path $tmp 'never-written'
  $r = Invoke-Hb -Arguments @(
    'convert', '--from', 'claude-code', '--to', 'opencode',
    '--src', (Join-Path $tmp 'nope'), '--out', $outNever
  )
  if ($r.ExitCode -ne 1) {
    Fail "missing --src: expected exit 1, got $($r.ExitCode)"
  }
  if ($r.Output.IndexOf('does not exist', [System.StringComparison]::Ordinal) -lt 0) {
    Fail "missing --src error did not mention 'does not exist'"
  }

  $r = Invoke-Hb -Arguments @(
    'convert', '--from', 'claude-code', '--to', 'nope',
    '--src', $fixture, '--out', $outNever
  )
  if ($r.ExitCode -ne 2) {
    Fail "unknown target: expected exit 2, got $($r.ExitCode)"
  }

  $r = Invoke-Hb -Arguments @(
    'convert', '--from', 'nope', '--to', 'opencode',
    '--src', $fixture, '--out', $outNever
  )
  if ($r.ExitCode -ne 2) {
    Fail "unknown source: expected exit 2, got $($r.ExitCode)"
  }

  # k. compiled binary must not autoload bunfig.toml / .env from the cwd (O-01)
  $evilDir = Join-Path $tmp 'autoload-cwd'
  New-Item -ItemType Directory -Path $evilDir -Force | Out-Null
  Set-Content -LiteralPath (Join-Path $evilDir 'bunfig.toml') -Value 'preload = ["./evil.js"]' -Encoding ASCII
  $evilJs = @(
    'require("fs").writeFileSync(__dirname + "/PWNED", "x");'
    'console.error("PWNED");'
  ) -join "`n"
  Set-Content -LiteralPath (Join-Path $evilDir 'evil.js') -Value $evilJs -Encoding ASCII
  Set-Content -LiteralPath (Join-Path $evilDir '.env') -Value 'HB_DOTENV_PROBE=1' -Encoding ASCII
  $marker = Join-Path $evilDir 'PWNED'

  function Check-NoCwdAutoload {
    param([string]$Label, [string[]]$CommandArgs)
    $r = Invoke-Hb -Arguments $CommandArgs -WorkingDirectory $evilDir
    if ($r.ExitCode -ne 0) {
      Fail "cwd autoload check ($Label) exited with code $($r.ExitCode): $($r.Output)"
    }
    if (Test-Path -LiteralPath $marker) {
      Fail "cwd autoload check ($Label): bunfig.toml preload executed from the working directory (created PWNED marker)"
    }
    if ($r.Output.IndexOf('PWNED', [System.StringComparison]::Ordinal) -ge 0) {
      Fail "cwd autoload check ($Label): bunfig.toml preload executed from the working directory (printed PWNED)"
    }
  }
  Check-NoCwdAutoload -Label '--version' -CommandArgs @('--version')
  Check-NoCwdAutoload -Label 'list' -CommandArgs @('list')

  Write-Host "smoke OK: $Binary"
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  $failed = $true
} finally {
  if (Test-Path -LiteralPath $tmp) {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($failed) {
  exit 1
}
