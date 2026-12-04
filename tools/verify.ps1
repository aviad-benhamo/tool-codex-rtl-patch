<#
.SYNOPSIS
  Local verification gate (ci:local) for tool-codex-rtl-patch.

.DESCRIPTION
  Runs runtime parity checks, PowerShell AST syntax checks, Node.js syntax checks,
  repository metadata checks, and all Node.js test suites in parallel.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$sw = [Diagnostics.Stopwatch]::StartNew()
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$errors = [Collections.Generic.List[string]]::new()
$warnings = [Collections.Generic.List[string]]::new()
$skipRx = '[\\/](\.git|\.agents|\.codex|\.gemini|node_modules|CodexRtl|app)[\\/]'

function Start-HiddenProcess {
    param(
        [Parameter(Mandatory)][string]$FileName,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$WorkingDirectory
    )

    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $FileName
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true

    $escapedArgs = foreach ($arg in $Arguments) {
        if ($arg -match '[\s"]') {
            '"' + ($arg -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
        } else {
            $arg
        }
    }
    $psi.Arguments = ($escapedArgs -join ' ')

    $proc = [Diagnostics.Process]::new()
    $proc.StartInfo = $psi
    $null = $proc.Start()

    return [PSCustomObject]@{
        Process    = $proc
        StdOutTask = $proc.StandardOutput.ReadToEndAsync()
        StdErrTask = $proc.StandardError.ReadToEndAsync()
    }
}

# 1. Runtime parity check
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    $errors.Add('[Runtime] Node.js is required (>= 22) but was not found on PATH.')
} else {
    $nodeVersionRaw = (& node -v 2>$null | Out-String).Trim()
    if ($nodeVersionRaw -match '^v(\d+)\.') {
        $nodeMajor = [int]$Matches[1]
        if ($nodeMajor -lt 22) {
            $warnings.Add("[Runtime] Node.js $nodeVersionRaw is older than required >= v22.")
        }
    } else {
        $warnings.Add("[Runtime] Could not parse Node.js version '$nodeVersionRaw'.")
    }
}

$psExeCmd = Get-Command powershell.exe -ErrorAction SilentlyContinue
if (-not $psExeCmd) {
    $errors.Add('[Runtime] Windows PowerShell (powershell.exe) was not found on PATH.')
}

# 2. Launch JS syntax checks and test suites in parallel
$jsTargets = @(
    (Join-Path $repoRoot 'src\codex-rtl-patch.js')
)
$testFiles = @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'tests') -File -Filter '*.test.js' | Sort-Object Name)
$jsTargets += @($testFiles | ForEach-Object { $_.FullName })

$parallelJobs = [Collections.Generic.List[object]]::new()
if ($nodeCmd) {
    foreach ($jsFile in $jsTargets) {
        $rel = $jsFile.Substring($repoRoot.Length).TrimStart('\', '/') -replace '\\', '/'
        $parallelJobs.Add([PSCustomObject]@{
            Kind   = 'Syntax'
            Label  = "node --check $rel"
            Handle = Start-HiddenProcess -FileName $nodeCmd.Source -Arguments @('--check', $jsFile) -WorkingDirectory $repoRoot
        })
    }
    foreach ($tf in $testFiles) {
        $rel = $tf.FullName.Substring($repoRoot.Length).TrimStart('\', '/') -replace '\\', '/'
        $parallelJobs.Add([PSCustomObject]@{
            Kind   = 'Test'
            Label  = $rel
            Handle = Start-HiddenProcess -FileName $nodeCmd.Source -Arguments @($tf.FullName) -WorkingDirectory $repoRoot
        })
    }
}

# 3. Synchronous static checks (run while Node child processes execute concurrently)
$hookPath = Join-Path $repoRoot '.githooks\pre-push'
if ((Test-Path -LiteralPath $hookPath -PathType Leaf) -and ([IO.File]::ReadAllText($hookPath)).Contains("`r")) {
    $errors.Add('[Structure] .githooks/pre-push must use LF line endings.')
}

$jsonFiles = @(Get-ChildItem -LiteralPath $repoRoot -Recurse -File -Filter '*.json' | Where-Object { $_.FullName -notmatch $skipRx })
foreach ($jf in $jsonFiles) {
    $rel = $jf.FullName.Substring($repoRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    try {
        $data = Get-Content -LiteralPath $jf.FullName -Raw -Encoding utf8 | ConvertFrom-Json
        if ($rel -eq '.github/labels.area.json') {
            $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
            foreach ($item in @($data)) {
                if (-not $item.name -or $item.color -notmatch '^[0-9a-fA-F]{6}$' -or -not $item.description) {
                    $errors.Add("[Labels] Invalid entry '$($item.name)' in '$rel'.")
                } elseif (-not $seen.Add($item.name)) {
                    $errors.Add("[Labels] Duplicate entry '$($item.name)' in '$rel'.")
                } elseif ($item.name -cnotmatch '^Area: \S') {
                    $errors.Add("[Labels] Non-Area label '$($item.name)' in '$rel'.")
                }
            }
        }
    } catch {
        $errors.Add("[JSON] '$rel': $($_.Exception.Message)")
    }
}

$psFiles = @(Get-ChildItem -LiteralPath $repoRoot -Recurse -File -Filter '*.ps1' | Where-Object { $_.FullName -notmatch $skipRx })
foreach ($pf in $psFiles) {
    $rel = $pf.FullName.Substring($repoRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    $tokens = $null
    $parseErrors = $null
    $null = [Management.Automation.Language.Parser]::ParseFile($pf.FullName, [ref]$tokens, [ref]$parseErrors)
    foreach ($pe in @($parseErrors)) {
        $errors.Add("[PS1] '$rel':$($pe.Extent.StartLineNumber) - $($pe.Message)")
    }
}

$agentsPath = Join-Path $repoRoot 'AGENTS.md'
if (Test-Path -LiteralPath $agentsPath -PathType Leaf) {
    $agentsNorm = [IO.File]::ReadAllText($agentsPath) -replace "`r`n", "`n"
    $agentsLines = $agentsNorm.TrimEnd("`n") -split "`n"
    $agentsTokens = [math]::Ceiling($agentsNorm.Length / 4.0)
    if ($agentsLines.Count -gt 40) {
        $errors.Add("[Budget] 'AGENTS.md' lines $($agentsLines.Count) > 40.")
    }
    if ($agentsTokens -gt 350) {
        $errors.Add("[Budget] 'AGENTS.md' tokens $agentsTokens > 350.")
    }
}

$mdFiles = @(Get-ChildItem -LiteralPath $repoRoot -Recurse -File -Filter '*.md' | Where-Object { $_.FullName -notmatch $skipRx })
foreach ($mf in $mdFiles) {
    $rel = $mf.FullName.Substring($repoRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    $norm = [IO.File]::ReadAllText($mf.FullName) -replace "`r`n", "`n"
    $lines = $norm.TrimEnd("`n") -split "`n"
    $fence = $false
    $dir = Split-Path $mf.FullName -Parent
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match '^\s*(`{3,}|~{3,})') {
            $fence = -not $fence
            continue
        }
        if ($fence) { continue }
        $stripped = [regex]::Replace($lines[$i], '`[^`]*`', 'CODE')
        foreach ($m in [regex]::Matches($stripped, '(?<!!)\[[^\]]*\]\(([^)]+)\)')) {
            $target = ($m.Groups[1].Value.Trim() -split '\s+')[0]
            if ($target -match '^(https?:|mailto:|#)') { continue }
            $pathOnly = ($target -split '#')[0]
            if ($pathOnly -and -not (Test-Path -LiteralPath ([IO.Path]::GetFullPath((Join-Path $dir ([Uri]::UnescapeDataString($pathOnly))))))) {
                $errors.Add("[Link] Broken '$target' in '$rel':$($i + 1)")
            }
        }
    }
}

# 4. Collect parallel JS syntax & test results
foreach ($job in $parallelJobs) {
    $proc = $job.Handle.Process
    $proc.WaitForExit()
    $stdout = $job.Handle.StdOutTask.GetAwaiter().GetResult().Trim()
    $stderr = $job.Handle.StdErrTask.GetAwaiter().GetResult().Trim()
    $exitCode = $proc.ExitCode
    $proc.Dispose()

    if ($exitCode -ne 0) {
        $detail = @($stderr, $stdout | Where-Object { $_ }) -join ' | '
        $errors.Add("[$($job.Kind)] $($job.Label) failed (exit $exitCode): $detail")
    } elseif ($job.Kind -eq 'Test' -and $stdout) {
        Write-Host "  PASS $($job.Label): $stdout"
    }
}

$sw.Stop()
foreach ($w in $warnings) {
    Write-Host "  WARN: $w" -ForegroundColor Yellow
}

Write-Host ("=== ci:local ({0} ms) | PS1: {1} | JS: {2} | Tests: {3} | JSON: {4} | MD: {5} ===" -f `
    $sw.ElapsedMilliseconds, $psFiles.Count, $jsTargets.Count, $testFiles.Count, $jsonFiles.Count, $mdFiles.Count)

if ($errors.Count -gt 0) {
    foreach ($e in $errors) {
        Write-Host "  ERROR: $e" -ForegroundColor Red
    }
    exit 1
}

Write-Host 'Result: 100% PASSED' -ForegroundColor Green
