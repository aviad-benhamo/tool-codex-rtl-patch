const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const repoRoot = path.join(__dirname, "..");
const launcher = fs.readFileSync(
  path.join(repoRoot, "src", "launch-codex.ps1"),
  "utf8"
);
const installer = fs.readFileSync(path.join(repoRoot, "install.ps1"), "utf8");
const rtlPatch = fs.readFileSync(
  path.join(repoRoot, "src", "codex-rtl-patch.js"),
  "utf8"
);

assert.doesNotMatch(launcher, /StopExisting/);
assert.match(launcher, /Get-AppxPackage -Name 'OpenAI\.Codex'/);
assert.match(launcher, /function Resolve-CodexRuntimeExecutable/);
assert.match(
  launcher,
  /foreach \(\$executableName in @\('ChatGPT\.exe', 'Codex\.exe'\)\)/
);
assert.match(
  launcher,
  /No supported Codex Desktop runtime executable was found in:/
);

const runtimeResolverStart = launcher.indexOf(
  "function Resolve-CodexRuntimeExecutable"
);
const runtimeResolverEnd = launcher.indexOf(
  "\nfunction Get-CodexDesktopAppDirs",
  runtimeResolverStart
);
assert.notEqual(runtimeResolverStart, -1, "Could not locate runtime resolver");
assert.notEqual(runtimeResolverEnd, -1, "Could not delimit runtime resolver");

const runtimeResolver = launcher.slice(runtimeResolverStart, runtimeResolverEnd);
const runtimeResolverTest = `
$ErrorActionPreference = 'Stop'
${runtimeResolver}
function Test-Path {
    param([string]$LiteralPath, [string]$PathType)
    return $script:runtimePaths -contains $LiteralPath
}

$runtimeDir = 'C:\\runtime'
$script:runtimePaths = @('C:\\runtime\\ChatGPT.exe', 'C:\\runtime\\Codex.exe')
if ((Resolve-CodexRuntimeExecutable $runtimeDir) -ne 'C:\\runtime\\ChatGPT.exe') {
    throw 'ChatGPT.exe was not preferred over Codex.exe.'
}

$script:runtimePaths = @('C:\\runtime\\Codex.exe')
if ((Resolve-CodexRuntimeExecutable $runtimeDir) -ne 'C:\\runtime\\Codex.exe') {
    throw 'Codex.exe fallback was not selected.'
}

$script:runtimePaths = @()
try {
    Resolve-CodexRuntimeExecutable $runtimeDir | Out-Null
    throw 'Resolver did not fail when no runtime executable existed.'
} catch {
    if ($_.Exception.Message -notmatch 'Expected ChatGPT.exe or Codex.exe') {
        throw
    }
}
`;
const runtimeResolverResult = childProcess.spawnSync(
  "powershell.exe",
  ["-NoProfile", "-Command", "-"],
  { encoding: "utf8", input: runtimeResolverTest }
);
assert.equal(
  runtimeResolverResult.status,
  0,
  runtimeResolverResult.stderr || runtimeResolverResult.stdout
);
assert.match(launcher, /\$statePath = Join-Path \$installRoot 'patch-state\.json'/);
assert.match(launcher, /packageVersion/);
assert.match(launcher, /installerScriptPath/);
assert.match(launcher, /function Resolve-InstallerScriptPath/);
assert.match(launcher, /function Update-PatchStateInstallerPath/);
assert.match(launcher, /tool-codex-rtl-patch/);
assert.match(launcher, /function Confirm-RtlLaunch/);
assert.match(launcher, /Select Yes to rebuild RTL now\./);
assert.match(launcher, /Select No to continue launching the stale RTL copy\./);
assert.match(launcher, /Invoke-RtlRebuild/);
assert.match(launcher, /function Test-IsAdministrator/);
assert.match(launcher, /\$installerStartParameters\.Verb = 'RunAs'/);
assert.match(launcher, /Start-Process @installerStartParameters/);
assert.match(launcher, /Codex RTL rebuild requires administrator approval/);
assert.doesNotMatch(launcher, /taskkill\.exe\s+\/IM\s+Codex\.exe\s+\/F/i);
assert.doesNotMatch(launcher, /Stop-Process\s+-Name\s+Codex/i);
assert.doesNotMatch(launcher, /\\.vscode\\extensions/i);
assert.match(launcher, /function Get-CodexDesktopAppDirs/);
assert.match(launcher, /function Get-CodexDesktopProcesses/);
assert.match(launcher, /Get-CimInstance Win32_Process/);
assert.match(launcher, /ExecutablePath/);
assert.match(launcher, /\$runtimeExecutableNames = @\('ChatGPT\.exe', 'Codex\.exe'\)/);
assert.match(launcher, /\$runtimeExecutableNames -contains \$_\.Name/);
assert.match(launcher, /function Test-UnderPath/);
assert.match(launcher, /Stop-Process -Id \$process\.ProcessId -Force/);
assert.match(launcher, /Stop-CodexDesktopProcesses\s*\r?\n\s*Start-Rtl/);
assert.match(launcher, /Stop-CodexDesktopProcesses\s*\r?\nStart-Process -FilePath \(Join-Path \$env:WINDIR 'explorer\.exe'\)/);

assert.match(
  installer,
  /-ShortcutPath \$RtlShortcutPath\s+`\r?\n\s+-TargetPath \$PowerShellPath\s+`\r?\n\s+-Arguments "\$launcherBaseArguments -Variant Rtl"/
);
assert.match(
  installer,
  /-ShortcutPath \$OriginalShortcutPath\s+`\r?\n\s+-TargetPath \$PowerShellPath\s+`\r?\n\s+-Arguments "\$launcherBaseArguments -Variant Original"/
);
assert.doesNotMatch(installer, /RtlLauncherShortcutPath|OriginalLauncherShortcutPath/);
assert.doesNotMatch(installer, /-Variant Rtl -StopExisting|-Variant Original -StopExisting/);
assert.doesNotMatch(installer, /Stop running Codex processes/i);
assert.doesNotMatch(installer, /stop existing Codex processes/i);
assert.match(installer, /Remove-LegacyShortcuts/);
assert.match(installer, /installerScriptPath = \$ScriptPath/);
assert.match(installer, /repositoryDir = \$ThisDir/);
assert.match(installer, /function Resolve-CodexRuntimeExecutable/);
assert.match(
  installer,
  /foreach \(\$executableName in @\('ChatGPT\.exe', 'Codex\.exe'\)\)/
);
assert.match(
  installer,
  /No supported Codex Desktop runtime executable was found in:/
);
assert.match(installer, /\$sourceRuntime = Resolve-CodexRuntimeExecutable \$sourceAppDir/);
assert.match(installer, /\$targetRuntime = Resolve-CodexRuntimeExecutable \$TargetAppDir/);
assert.match(
  installer,
  /Start-Process -FilePath \$ExplorerPath -ArgumentList "shell:AppsFolder\\\$\(\$packageIdentityResult\.appUserModelId\)"/
);
assert.match(installer, /resources\\icon-chatgpt\.ico', 'resources\\icon\.ico/);
assert.match(installer, /function Get-AsarUnpackedEntries/);
assert.match(installer, /list --is-pack/);
assert.match(installer, /function Get-AsarUnpackPatterns/);
assert.match(installer, /function ConvertTo-AsarFileGlob/);
assert.match(installer, /matches --unpack against the basename on Windows/);
assert.match(installer, /--unpack-dir/);
assert.match(installer, /function Assert-AsarUnpackedEntriesPreserved/);
assert.match(installer, /Preserved \$\(\$patchedUnpackedEntries\.Count\) unpacked ASAR entries/);
assert.match(installer, /src\\update-asar-integrity\.ps1/);
assert.match(installer, /src\\register-rtl-package-identity\.ps1/);
assert.match(installer, /Registering local package identity/);
assert.match(installer, /rtlIdentityPackageFullName/);
assert.match(installer, /rtlAppUserModelId/);
assert.match(installer, /Updating embedded ASAR integrity metadata/);
assert.match(installer, /sourceAsarHeaderSha256/);
assert.match(installer, /patchedAsarHeaderSha256/);
assert.match(installer, /patchedAsarSha256/);
assert.match(installer, /patchedAsarRelativePath/);
assert.match(installer, /\$StagingAppDir = Join-Path \$InstallRoot 'app\.staging'/);
assert.match(installer, /function Promote-StagedRtlCopy/);
assert.match(installer, /function Resolve-CodexWebviewArchive/);
assert.match(installer, /\$originalIcon = if \(\$rtlIcon\) \{ \$rtlIcon \}/);
assert.match(installer, /\[string\]\$LogPath = ''/);
assert.match(installer, /rebuild-latest\.log/);
assert.match(installer, /last-rebuild-error\.txt/);
assert.match(launcher, /src\\update-asar-integrity\.ps1/);
assert.match(launcher, /src\\register-rtl-package-identity\.ps1/);
assert.match(launcher, /rebuild-latest\.log/);
assert.match(launcher, /last-rebuild-error\.txt/);
assert.match(launcher, /-LogPath/);
assert.match(launcher, /function Get-RtlShellTarget/);
assert.match(launcher, /shell:AppsFolder\\\$appUserModelId/);

const webviewResolverStart = installer.indexOf("function Get-AsarHeaderJson");
const webviewResolverEnd = installer.indexOf(
  "\nfunction Copy-PatchFile",
  webviewResolverStart
);
assert.notEqual(webviewResolverStart, -1, "Could not locate webview archive resolver");
assert.notEqual(webviewResolverEnd, -1, "Could not delimit webview archive resolver");

const unpackPreservedStart = installer.indexOf(
  "function Assert-AsarUnpackedEntriesPreserved"
);
const unpackPreservedEnd = installer.indexOf(
  "\nfunction Patch-Asar",
  unpackPreservedStart
);
assert.notEqual(unpackPreservedStart, -1, "Could not locate unpack assertion");
assert.notEqual(unpackPreservedEnd, -1, "Could not delimit unpack assertion");

const webviewResolverCode = installer.slice(webviewResolverStart, webviewResolverEnd);
const unpackPreservedCode = installer.slice(unpackPreservedStart, unpackPreservedEnd);

const webviewResolverTest = `
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
function Write-Warn([string]$Message) { }
${webviewResolverCode}
${unpackPreservedCode}

function New-TestAsar([string]$Path, [string]$HeaderJson) {
    $headerBytes = [System.Text.Encoding]::UTF8.GetBytes($HeaderJson)
    $paddedLen = [int]([Math]::Ceiling($headerBytes.Length / 4.0) * 4)
    $headerPickleSize = 8 + $paddedLen
    $archive = New-Object byte[] (8 + $headerPickleSize)
    [BitConverter]::GetBytes([uint32]4).CopyTo($archive, 0)
    [BitConverter]::GetBytes([uint32]$headerPickleSize).CopyTo($archive, 4)
    [BitConverter]::GetBytes([uint32](4 + $paddedLen)).CopyTo($archive, 8)
    [BitConverter]::GetBytes([uint32]$headerBytes.Length).CopyTo($archive, 12)
    [Array]::Copy($headerBytes, 0, $archive, 16, $headerBytes.Length)
    [System.IO.File]::WriteAllBytes($Path, $archive)
}

Assert-AsarUnpackedEntriesPreserved @() @()

$root = Join-Path ([System.IO.Path]::GetTempPath()) ('codex-rtl-wv-test-' + [guid]::NewGuid().ToString('N'))
try {
    # Case 1: Split app.asar + webview.asar (26.1123+ layout)
    $app1 = Join-Path $root 'split'
    $res1 = Join-Path $app1 'resources'
    New-Item -ItemType Directory -Force $res1 | Out-Null
    New-TestAsar (Join-Path $res1 'app.asar') '{"files":{"package.json":{"size":10}}}'
    New-TestAsar (Join-Path $res1 'webview.asar') '{"files":{"webview":{"files":{"index.html":{"size":20}}}}}'
    $resolved1 = Resolve-CodexWebviewArchive $app1
    if ($resolved1.RelativePath -ne 'resources\\webview.asar' -or $resolved1.WebviewSubdir -ne 'webview') {
        throw "Unexpected split resolution: $($resolved1 | ConvertTo-Json -Compress)"
    }

    # Case 2: Legacy single app.asar layout
    $app2 = Join-Path $root 'legacy'
    $res2 = Join-Path $app2 'resources'
    New-Item -ItemType Directory -Force $res2 | Out-Null
    New-TestAsar (Join-Path $res2 'app.asar') '{"files":{"webview":{"files":{"index.html":{"size":20}}}}}'
    $resolved2 = Resolve-CodexWebviewArchive $app2
    if ($resolved2.RelativePath -ne 'resources\\app.asar' -or $resolved2.WebviewSubdir -ne 'webview') {
        throw "Unexpected legacy resolution: $($resolved2 | ConvertTo-Json -Compress)"
    }

    # Case 3: Root index.html layout inside webview.asar
    $app3 = Join-Path $root 'roothtml'
    $res3 = Join-Path $app3 'resources'
    New-Item -ItemType Directory -Force $res3 | Out-Null
    New-TestAsar (Join-Path $res3 'webview.asar') '{"files":{"index.html":{"size":20}}}'
    $resolved3 = Resolve-CodexWebviewArchive $app3
    if ($resolved3.RelativePath -ne 'resources\\webview.asar' -or $resolved3.WebviewSubdir -ne '') {
        throw "Unexpected root index.html resolution: $($resolved3 | ConvertTo-Json -Compress)"
    }

    # Case 4: Missing index.html everywhere -> throw
    $app4 = Join-Path $root 'missing'
    $res4 = Join-Path $app4 'resources'
    New-Item -ItemType Directory -Force $res4 | Out-Null
    New-TestAsar (Join-Path $res4 'app.asar') '{"files":{"package.json":{"size":10}}}'
    $threw = $false
    try {
        Resolve-CodexWebviewArchive $app4 | Out-Null
    } catch {
        if ($_.Exception.Message -match 'Could not find webview index\.html') {
            $threw = $true
        }
    }
    if (-not $threw) {
        throw 'Expected Resolve-CodexWebviewArchive to throw when index.html is missing.'
    }
} finally {
    if (Test-Path -LiteralPath $root) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    }
}
`;

const webviewResolverResult = childProcess.spawnSync(
  "powershell.exe",
  ["-NoProfile", "-Command", "-"],
  { encoding: "utf8", input: webviewResolverTest }
);
assert.equal(
  webviewResolverResult.status,
  0,
  webviewResolverResult.stderr || webviewResolverResult.stdout
);

assert.doesNotMatch(rtlPatch, /patch-state\.json|installerScriptPath|Get-AppxPackage/);

console.log("Launcher guard wiring tests passed.");
