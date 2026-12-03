<# 
.SYNOPSIS
  Installs a local RTL-enabled copy of Codex Desktop.

.DESCRIPTION
  This installer does not modify the Microsoft Store/MSIX package under
  WindowsApps. It copies the Codex app folder to LocalAppData, patches the
  copied app.asar, and creates separate guarded desktop shortcuts for the
  patched RTL copy and the original Microsoft Store application.
#>
param(
    [switch]$DryRun,
    [switch]$Launch,
    [switch]$InstallTaskbarShortcutOnly,
    [string]$LogPath = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$PatchVersion = '0.1.0'
$AsarPackage = '@electron/asar@4.2.0'
$InstallRoot = Join-Path $env:LOCALAPPDATA 'OpenAI\CodexRtl'
$TargetAppDir = Join-Path $InstallRoot 'app'
$StagingAppDir = Join-Path $InstallRoot 'app.staging'
$BackupAppDir = Join-Path $InstallRoot 'app.previous'
$LogsDir = Join-Path $InstallRoot 'logs'
$DefaultLogPath = Join-Path $LogsDir 'rebuild-latest.log'
$StatePath = Join-Path $InstallRoot 'patch-state.json'
$DesktopPath = [Environment]::GetFolderPath('Desktop')
$RtlShortcutPath = Join-Path $DesktopPath 'Codex RTL.lnk'
$OriginalShortcutPath = Join-Path $DesktopPath 'Codex (Original).lnk'
$ChatGptShortcutPath = Join-Path $DesktopPath 'ChatGPT.lnk'
$LegacyShortcutPaths = @(
    (Join-Path $DesktopPath 'Launch Codex RTL.lnk'),
    (Join-Path $DesktopPath 'Launch Codex Original.lnk')
)
$ExplorerPath = Join-Path $env:WINDIR 'explorer.exe'
$PowerShellPath = Join-Path $PSHOME 'powershell.exe'
$OriginalAppUserModelId = 'OpenAI.Codex_2p2nqsd0c76g0!App'
$OriginalShellTarget = "shell:AppsFolder\$OriginalAppUserModelId"
$ScriptPath = $MyInvocation.MyCommand.Path
$ThisDir = if ($ScriptPath) { Split-Path -Parent $ScriptPath } else { (Get-Location).Path }
$PatchJsSource = Join-Path $ThisDir 'src\codex-rtl-patch.js'
$AsarIntegrityUpdaterSource = Join-Path $ThisDir 'src\update-asar-integrity.ps1'
$PackageIdentityRegistrarSource = Join-Path $ThisDir 'src\register-rtl-package-identity.ps1'
$LauncherScriptSource = Join-Path $ThisDir 'src\launch-codex.ps1'
$LauncherScriptPath = Join-Path $InstallRoot 'launch-codex.ps1'
$TaskbarActivatorSource = Join-Path $ThisDir 'src\activate-chatgpt.ps1'
$TaskbarActivatorPath = Join-Path $InstallRoot 'activate-chatgpt.ps1'
$TaskbarAppUserModelId = 'com.openai.codex'

$script:CurrentStep = 'Initializing'

function Write-Step([string]$Message) {
    $script:CurrentStep = $Message
    Write-Host "`n==> $Message" -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
    Write-Host "OK  $Message" -ForegroundColor Green
}

function Write-Warn([string]$Message) {
    Write-Host "WARN $Message" -ForegroundColor Yellow
}

function Resolve-FullPath([string]$Path) {
    $full = [System.IO.Path]::GetFullPath($Path)
    return $full.TrimEnd('\')
}

function Assert-UnderPath([string]$Child, [string]$Parent) {
    $childFull = Resolve-FullPath $Child
    $parentFull = Resolve-FullPath $Parent
    if (-not ($childFull.Equals($parentFull, [System.StringComparison]::OrdinalIgnoreCase) -or
              $childFull.StartsWith($parentFull + '\', [System.StringComparison]::OrdinalIgnoreCase))) {
        throw "Refusing to operate outside expected directory. Child='$childFull' Parent='$parentFull'"
    }
}

function Get-CodexPackage {
    $pkg = Get-AppxPackage -Name 'OpenAI.Codex' -ErrorAction SilentlyContinue |
        Sort-Object Version -Descending |
        Select-Object -First 1
    if ($pkg -and $pkg.InstallLocation) {
        return $pkg
    }
    throw 'OpenAI.Codex package was not found. Install Codex Desktop first.'
}

function Resolve-CodexRuntimeExecutable([string]$AppDir) {
    foreach ($executableName in @('ChatGPT.exe', 'Codex.exe')) {
        $candidate = Join-Path $AppDir $executableName
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }

    throw "No supported Codex Desktop runtime executable was found in: $AppDir. Expected ChatGPT.exe or Codex.exe."
}

function Resolve-CodexRuntimeIconRelativePath([string]$AppDir) {
    foreach ($relativePath in @('resources\icon-chatgpt.ico', 'resources\icon.ico')) {
        if (Test-Path -LiteralPath (Join-Path $AppDir $relativePath) -PathType Leaf) {
            return $relativePath
        }
    }

    return $null
}

function Get-NpxCommand {
    $cmd = Get-Command 'npx.cmd' -ErrorAction SilentlyContinue
    if (-not $cmd) { $cmd = Get-Command 'npx' -ErrorAction SilentlyContinue }
    if (-not $cmd) {
        throw 'Node.js/npm npx was not found. Install Node.js 22+ or newer, then rerun this installer.'
    }
    return $cmd.Source
}

function Assert-LocalPatchFile {
    if (-not (Test-Path -LiteralPath $PatchJsSource -PathType Leaf)) {
        throw "Required local patch file was not found: $PatchJsSource. Restore src\codex-rtl-patch.js in this repository and rerun the installer. Remote downloads are disabled."
    }
}

function Assert-LocalAsarIntegrityUpdater {
    if (-not (Test-Path -LiteralPath $AsarIntegrityUpdaterSource -PathType Leaf)) {
        throw "Required ASAR integrity updater was not found: $AsarIntegrityUpdaterSource"
    }
}

function Assert-LocalPackageIdentityRegistrar {
    if (-not (Test-Path -LiteralPath $PackageIdentityRegistrarSource -PathType Leaf)) {
        throw "Required package identity registrar was not found: $PackageIdentityRegistrarSource"
    }
}

function Test-IsAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-LocalLauncherScript {
    if (-not (Test-Path -LiteralPath $LauncherScriptSource -PathType Leaf)) {
        throw "Required launcher script was not found: $LauncherScriptSource"
    }
}

function Assert-LocalTaskbarActivator {
    if (-not (Test-Path -LiteralPath $TaskbarActivatorSource -PathType Leaf)) {
        throw "Required taskbar activator script was not found: $TaskbarActivatorSource"
    }
}

function Install-LauncherScript {
    Assert-LocalLauncherScript

    if ($DryRun) {
        Write-Host "DRY RUN copy launcher script to `"$LauncherScriptPath`""
        return
    }

    New-Item -ItemType Directory -Force $InstallRoot | Out-Null
    Copy-Item -LiteralPath $LauncherScriptSource -Destination $LauncherScriptPath -Force
    Write-Ok "Installed launcher script: $LauncherScriptPath"
}

function Install-TaskbarActivator {
    Assert-LocalTaskbarActivator
    if ($DryRun) {
        Write-Host "DRY RUN copy taskbar activator script to `"$TaskbarActivatorPath`""
        return
    }

    New-Item -ItemType Directory -Force $InstallRoot | Out-Null
    Copy-Item -LiteralPath $TaskbarActivatorSource -Destination $TaskbarActivatorPath -Force
    Write-Ok "Installed taskbar activator script: $TaskbarActivatorPath"
}

function Invoke-RobocopyMirror([string]$Source, [string]$Destination) {
    if ($DryRun) {
        Write-Host "DRY RUN robocopy `"$Source`" `"$Destination`" /MIR"
        return
    }

    New-Item -ItemType Directory -Force $Destination | Out-Null
    & robocopy $Source $Destination /MIR /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Host
    $code = $LASTEXITCODE
    if ($code -gt 7) {
        throw "robocopy failed with exit code $code"
    }
}

function Remove-TreeBestEffort([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    Assert-UnderPath $Path ([System.IO.Path]::GetTempPath())

    $fullPath = Resolve-FullPath $Path
    $longPath = '\\?\' + $fullPath

    try {
        Remove-Item -LiteralPath $longPath -Recurse -Force -ErrorAction Stop
        return
    } catch {
        Write-Warn "Long-path cleanup failed, retrying normal PowerShell cleanup: $($_.Exception.Message)"
    }

    try {
        Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
        return
    } catch {
        Write-Warn "PowerShell cleanup failed, retrying with .NET: $($_.Exception.Message)"
    }

    try {
        [System.IO.Directory]::Delete($Path, $true)
        return
    } catch {
        Write-Warn "Could not fully remove temporary folder: $Path"
    }
}

function Remove-ManagedDirectory([string]$Path, [string]$AllowedParent) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    Assert-UnderPath $Path $AllowedParent

    $fullPath = Resolve-FullPath $Path
    $longPath = '\\?\' + $fullPath

    try {
        Remove-Item -LiteralPath $longPath -Recurse -Force -ErrorAction Stop
        return
    } catch {
        Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop
    }
}

function Get-AsarHeaderJson([string]$AsarPath) {
    if (-not (Test-Path -LiteralPath $AsarPath -PathType Leaf)) {
        throw "ASAR archive was not found: $AsarPath"
    }

    $stream = [System.IO.File]::OpenRead($AsarPath)
    try {
        $sizePickle = New-Object byte[] 8
        if ($stream.Read($sizePickle, 0, $sizePickle.Length) -ne $sizePickle.Length) {
            throw "Could not read the ASAR size pickle: $AsarPath"
        }

        $headerPickleSize = [BitConverter]::ToUInt32($sizePickle, 4)
        if ($headerPickleSize -lt 8 -or $headerPickleSize -gt ($stream.Length - 8)) {
            throw "Invalid ASAR header pickle size in: $AsarPath"
        }

        $headerPickle = New-Object byte[] $headerPickleSize
        if ($stream.Read($headerPickle, 0, $headerPickle.Length) -ne $headerPickle.Length) {
            throw "Could not read the ASAR header pickle: $AsarPath"
        }

        $headerStringSize = [BitConverter]::ToUInt32($headerPickle, 4)
        if ($headerStringSize -gt ($headerPickle.Length - 8)) {
            throw "Invalid ASAR header string size in: $AsarPath"
        }

        $headerJson = [System.Text.Encoding]::UTF8.GetString($headerPickle, 8, $headerStringSize)
        return ($headerJson | ConvertFrom-Json)
    } finally {
        $stream.Dispose()
    }
}

function Test-AsarHeaderContainsPath([object]$HeaderNode, [string[]]$Segments) {
    $current = $HeaderNode
    foreach ($segment in $Segments) {
        if (-not $current -or -not ($current.PSObject.Properties.Name -contains 'files')) {
            return $false
        }
        $filesNode = $current.files
        if (-not $filesNode -or -not ($filesNode.PSObject.Properties.Name -contains $segment)) {
            return $false
        }
        $current = $filesNode.$segment
    }
    return ($null -ne $current)
}

function Resolve-CodexWebviewArchive([string]$AppDir) {
    $resourcesDir = Join-Path $AppDir 'resources'
    if (-not (Test-Path -LiteralPath $resourcesDir -PathType Container)) {
        throw "Codex resources directory was not found: $resourcesDir"
    }

    $allAsars = @(Get-ChildItem -LiteralPath $resourcesDir -Filter '*.asar' -File -ErrorAction SilentlyContinue | Sort-Object Name)
    if ($allAsars.Count -eq 0) {
        throw "No ASAR archives were found in: $resourcesDir"
    }

    $orderedCandidates = @()
    foreach ($preferredName in @('webview.asar', 'app.asar')) {
        $match = $allAsars | Where-Object { $_.Name.Equals($preferredName, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
        if ($match) {
            $orderedCandidates += $match
        }
    }
    foreach ($candidate in $allAsars) {
        if ($candidate.Name -notin @('webview.asar', 'app.asar')) {
            $orderedCandidates += $candidate
        }
    }

    $inspected = @()
    foreach ($candidate in $orderedCandidates) {
        $inspected += $candidate.Name
        try {
            $header = Get-AsarHeaderJson $candidate.FullName
        } catch {
            Write-Warn "Skipping unreadable ASAR header '$($candidate.Name)': $($_.Exception.Message)"
            continue
        }

        if (Test-AsarHeaderContainsPath $header @('webview', 'index.html')) {
            return [PSCustomObject]@{
                RelativePath = "resources\$($candidate.Name)"
                FullPath = $candidate.FullName
                WebviewSubdir = 'webview'
            }
        }

        if (Test-AsarHeaderContainsPath $header @('index.html')) {
            return [PSCustomObject]@{
                RelativePath = "resources\$($candidate.Name)"
                FullPath = $candidate.FullName
                WebviewSubdir = ''
            }
        }
    }

    throw "Could not find webview index.html inside any ASAR archive in $resourcesDir (inspected: $($inspected -join ', '))"
}

function Copy-PatchFile([string]$ExtractDir, [string]$WebviewSubdir = 'webview') {
    $assetsRelative = if ($WebviewSubdir) { "$WebviewSubdir\assets" } else { 'assets' }
    $assetsDir = Join-Path $ExtractDir $assetsRelative
    $dest = Join-Path $assetsDir 'codex-rtl-patch.js'
    Assert-LocalPatchFile

    if ($DryRun) {
        Write-Host "DRY RUN copy patch JS to $dest"
        return
    }

    New-Item -ItemType Directory -Force $assetsDir | Out-Null
    Copy-Item -LiteralPath $PatchJsSource -Destination $dest -Force
}

function Patch-IndexHtml([string]$ExtractDir, [string]$WebviewSubdir = 'webview') {
    $indexRelative = if ($WebviewSubdir) { "$WebviewSubdir\index.html" } else { 'index.html' }
    $indexPath = Join-Path $ExtractDir $indexRelative
    if ($DryRun) {
        Write-Host "DRY RUN patch $indexPath"
        return
    }

    if (-not (Test-Path -LiteralPath $indexPath)) {
        throw "Codex webview index was not found: $indexPath"
    }

    $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
    $html = [System.IO.File]::ReadAllText($indexPath)
    $usesRootAssets = $html -match 'src="/assets/'
    $script = if ($usesRootAssets) {
        '    <script type="module" src="/assets/codex-rtl-patch.js"></script>'
    } else {
        '    <script type="module" crossorigin src="./assets/codex-rtl-patch.js"></script>'
    }

    if ($html -match 'codex-rtl-patch\.js') {
        Write-Ok "$indexRelative already references codex-rtl-patch.js"
        return
    }

    $mainScriptPattern = '    <script type="module" crossorigin src="./assets/index-[^"]+\.js"></script>'
    $moduleAssetScriptPattern = '<script type="module"[^>]*\bsrc="(?:\./|/)assets/[^"]+\.js"[^>]*></script>'
    if ($html -match $mainScriptPattern) {
        $regex = New-Object System.Text.RegularExpressions.Regex -ArgumentList $mainScriptPattern
        $html = $regex.Replace($html, $script + "`r`n" + '$0', 1)
    } elseif ($html -match $moduleAssetScriptPattern) {
        $regex = New-Object System.Text.RegularExpressions.Regex -ArgumentList $moduleAssetScriptPattern
        $html = $regex.Replace($html, $script + "`r`n" + '$0', 1)
    } elseif ($html -match '</head>') {
        $html = $html -replace '</head>', ($script + "`r`n</head>")
    } elseif ($html -match '</body>') {
        $html = $html -replace '</body>', ($script + "`r`n</body>")
    } else {
        throw "Could not find a safe insertion point in $indexRelative"
    }

    [System.IO.File]::WriteAllText($indexPath, $html, $utf8NoBom)
    Write-Ok "Patched $indexRelative"
}

function Get-AsarUnpackedEntries([string]$AsarPath, [string]$Npx) {
    $listOutput = @(& $Npx --yes $AsarPackage list --is-pack $AsarPath)
    if ($LASTEXITCODE -ne 0) {
        throw "Could not inspect ASAR unpack metadata: $AsarPath"
    }

    return @(
        $listOutput |
            ForEach-Object {
                if ($_ -match '^unpack\s*:\s*\\(.+)$') {
                    $matches[1]
                }
            } |
            Where-Object { $_ } |
            Sort-Object -Unique
    )
}

function ConvertTo-AsarGlob([string[]]$Paths) {
    $normalized = @(
        $Paths |
            Where-Object { $_ } |
            ForEach-Object { $_.Replace('\', '/').TrimStart('/') } |
            Sort-Object -Unique
    )

    if ($normalized.Count -eq 0) {
        return $null
    }
    if ($normalized.Count -eq 1) {
        return $normalized[0]
    }

    return '{' + ($normalized -join ',') + '}'
}

function ConvertTo-AsarFileGlob([string[]]$Paths) {
    return ConvertTo-AsarGlob @(
        $Paths |
            ForEach-Object { Split-Path -Leaf $_ }
    )
}

function Get-AsarUnpackPatterns([string[]]$UnpackedEntries, [string]$ExtractDir) {
    $unpackedDirs = @()
    $unpackedFiles = @()

    foreach ($entry in $UnpackedEntries) {
        $relativePath = $entry.Replace('\', [System.IO.Path]::DirectorySeparatorChar)
        $extractedPath = Join-Path $ExtractDir $relativePath
        if (Test-Path -LiteralPath $extractedPath -PathType Container) {
            $unpackedDirs += $entry
        } elseif (Test-Path -LiteralPath $extractedPath -PathType Leaf) {
            $unpackedFiles += $entry
        } else {
            throw "An unpacked ASAR entry was not extracted: $entry"
        }
    }

    $rootDirs = @(
        $unpackedDirs |
            Where-Object {
                $candidate = $_
                -not ($unpackedDirs | Where-Object {
                    $_ -ne $candidate -and
                    $candidate.StartsWith($_.TrimEnd('\') + '\', [System.StringComparison]::OrdinalIgnoreCase)
                })
            }
    )

    $standaloneFiles = @(
        $unpackedFiles |
            Where-Object {
                $candidate = $_
                -not ($rootDirs | Where-Object {
                    $candidate.StartsWith($_.TrimEnd('\') + '\', [System.StringComparison]::OrdinalIgnoreCase)
                })
            }
    )

    return [PSCustomObject]@{
        # @electron/asar matches --unpack against the basename on Windows.
        # The exact post-pack comparison below rejects any accidental extra match.
        unpack = ConvertTo-AsarFileGlob $standaloneFiles
        unpackDir = ConvertTo-AsarGlob $rootDirs
    }
}

function Assert-AsarUnpackedEntriesPreserved(
    [string[]]$Expected,
    [string[]]$Actual
) {
    if ($Expected.Count -eq 0 -and $Actual.Count -eq 0) {
        return
    }

    $difference = @(Compare-Object -ReferenceObject @($Expected) -DifferenceObject @($Actual))
    if ($difference.Count -gt 0) {
        $summary = ($difference | ForEach-Object { "$($_.SideIndicator) $($_.InputObject)" }) -join '; '
        throw "ASAR unpack metadata changed while applying the RTL patch: $summary"
    }
}

function Patch-Asar([string]$AppDir, [string]$Npx, [object]$WebviewArchive) {
    $asarRelativePath = [string]$WebviewArchive.RelativePath
    $asarPath = Join-Path $AppDir $asarRelativePath
    $webviewSubdir = [string]$WebviewArchive.WebviewSubdir
    if ((-not $DryRun) -and (-not (Test-Path -LiteralPath $asarPath))) {
        throw "Target ASAR archive was not found in target app: $asarPath"
    }

    $originalUnpackedEntries = @()
    if (-not $DryRun) {
        $originalUnpackedEntries = @(Get-AsarUnpackedEntries $asarPath $Npx)
    }

    $tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('codex-rtl-asar-' + [guid]::NewGuid().ToString('N'))
    Assert-UnderPath $tempRoot ([System.IO.Path]::GetTempPath())

    try {
        if (-not $DryRun) {
            New-Item -ItemType Directory -Force $tempRoot | Out-Null
        }

        Write-Step "Extracting copied $asarRelativePath"
        if ($DryRun) {
            Write-Host "DRY RUN $Npx --yes $AsarPackage extract `"$asarPath`" `"$tempRoot`""
        } else {
            & $Npx --yes $AsarPackage extract $asarPath $tempRoot
            if ($LASTEXITCODE -ne 0) { throw "asar extract failed for $asarRelativePath" }
        }

        Write-Step 'Injecting RTL assets'
        Copy-PatchFile $tempRoot $webviewSubdir
        Patch-IndexHtml $tempRoot $webviewSubdir

        Write-Step "Packing patched $asarRelativePath"
        if ($DryRun) {
            Write-Host "DRY RUN $Npx --yes $AsarPackage pack [preserving official unpack metadata] `"$tempRoot`" `"$asarPath`""
        } else {
            $unpackPatterns = Get-AsarUnpackPatterns $originalUnpackedEntries $tempRoot
            $packArguments = @('--yes', $AsarPackage, 'pack')
            if ($unpackPatterns.unpack) {
                $packArguments += @('--unpack', $unpackPatterns.unpack)
            }
            if ($unpackPatterns.unpackDir) {
                $packArguments += @('--unpack-dir', $unpackPatterns.unpackDir)
            }
            $packArguments += @($tempRoot, $asarPath)

            & $Npx @packArguments
            if ($LASTEXITCODE -ne 0) { throw "asar pack failed for $asarRelativePath" }

            $patchedUnpackedEntries = @(Get-AsarUnpackedEntries $asarPath $Npx)
            Assert-AsarUnpackedEntriesPreserved $originalUnpackedEntries $patchedUnpackedEntries
            Write-Ok "Preserved $($patchedUnpackedEntries.Count) unpacked ASAR entries"
        }
    } finally {
        if ((-not $DryRun) -and (Test-Path -LiteralPath $tempRoot)) {
            Remove-TreeBestEffort $tempRoot
        }
    }
}

function New-WindowsShortcut {
    param(
        [Parameter(Mandatory = $true)][string]$ShortcutPath,
        [Parameter(Mandatory = $true)][string]$TargetPath,
        [string]$Arguments = '',
        [string]$WorkingDirectory = '',
        [string]$IconLocation = '',
        [Parameter(Mandatory = $true)][string]$Description
    )

    if ($DryRun) {
        $argumentSummary = if ($Arguments) { " $Arguments" } else { '' }
        Write-Host "DRY RUN create shortcut `"$ShortcutPath`" -> `"$TargetPath`"$argumentSummary"
        return
    }

    if (-not (Test-Path -LiteralPath $TargetPath -PathType Leaf)) {
        throw "Shortcut target was not found: $TargetPath"
    }

    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($ShortcutPath)
    $shortcut.TargetPath = $TargetPath
    if ($Arguments) {
        $shortcut.Arguments = $Arguments
    }
    if ($WorkingDirectory) {
        $shortcut.WorkingDirectory = $WorkingDirectory
    }
    if ($IconLocation -and (Test-Path -LiteralPath $IconLocation -PathType Leaf)) {
        $shortcut.IconLocation = $IconLocation
    }
    $shortcut.Description = $Description
    $shortcut.Save()
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut)
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
    Write-Ok "Created shortcut: $ShortcutPath"
}

function Set-ShortcutAppUserModelProperties(
    [string]$ShortcutPath,
    [string]$AppUserModelId,
    [string]$RelaunchCommand,
    [string]$RelaunchDisplayName,
    [string]$RelaunchIconResource
) {
    if ($DryRun) {
        Write-Host "DRY RUN set AppUserModel properties on `"$ShortcutPath`""
        return
    }

    if (-not ('CodexTaskbarShortcutProperties' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, Pack = 4)]
public struct PROPERTYKEY { public Guid fmtid; public uint pid; public PROPERTYKEY(string f, uint p) { fmtid = new Guid(f); pid = p; } }
[StructLayout(LayoutKind.Explicit)]
public struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pointerValue;
    public static PROPVARIANT FromString(string value) { return new PROPVARIANT { vt = 31, pointerValue = Marshal.StringToCoTaskMemUni(value) }; }
}
[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPropertyStore {
    int GetCount(out uint count); int GetAt(uint index, out PROPERTYKEY key); int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value); int Commit();
}
[ComImport, Guid("0000010b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPersistFile {
    void GetClassID(out Guid classId); void IsDirty(); void Load([MarshalAs(UnmanagedType.LPWStr)] string path, uint mode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string path, [MarshalAs(UnmanagedType.Bool)] bool remember); void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string path); void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string path);
}
[ComImport, Guid("00021401-0000-0000-C000-000000000046")]
public class ShellLink { }
public static class CodexTaskbarShortcutProperties {
    [DllImport("ole32.dll")] private static extern int PropVariantClear(ref PROPVARIANT value);
    private static void Set(IPropertyStore store, uint id, string value) {
        var key = new PROPERTYKEY("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3", id);
        var propertyValue = PROPVARIANT.FromString(value);
        try { Marshal.ThrowExceptionForHR(store.SetValue(ref key, ref propertyValue)); } finally { PropVariantClear(ref propertyValue); }
    }
    public static void SetTaskbarProperties(string path, string appId, string command, string name, string icon) {
        var link = (IPersistFile)new ShellLink();
        link.Load(path, 2);
        var store = (IPropertyStore)link;
        try { Set(store, 5, appId); Set(store, 2, command); Set(store, 4, name); Set(store, 3, icon); Marshal.ThrowExceptionForHR(store.Commit()); link.Save(path, true); }
        finally { Marshal.ReleaseComObject(store); Marshal.ReleaseComObject(link); }
    }
}
'@
    }

    [CodexTaskbarShortcutProperties]::SetTaskbarProperties($ShortcutPath, $AppUserModelId, $RelaunchCommand, $RelaunchDisplayName, $RelaunchIconResource)
}

function New-ChatGptShortcut(
    [string]$RtlAppDir,
    [string]$OriginalAppDir,
    [string]$RuntimeExecutableName,
    [string]$IconRelativePath,
    [string]$AppUserModelId = $TaskbarAppUserModelId
) {
    $rtlRuntime = Join-Path $RtlAppDir $RuntimeExecutableName
    if (-not $DryRun -and -not (Test-Path -LiteralPath $rtlRuntime -PathType Leaf)) {
        throw "Resolved Codex RTL runtime was not found: $rtlRuntime"
    }

    $rtlIcon = if ($IconRelativePath) { Join-Path $RtlAppDir $IconRelativePath } else { $null }
    $taskbarIcon = if ($rtlIcon) { $rtlIcon } else { $rtlRuntime }

    Set-ChatGptShortcutTarget $ChatGptShortcutPath $taskbarIcon $AppUserModelId
    Update-PinnedTaskbarChatGptShortcuts $rtlRuntime $taskbarIcon $AppUserModelId
}

function Set-ChatGptShortcutTarget(
    [string]$ShortcutPath,
    [string]$TaskbarIcon,
    [string]$AppUserModelId
) {
    $taskbarArguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$TaskbarActivatorPath`""
    $taskbarRelaunchCommand = "`"$PowerShellPath`" $taskbarArguments"
    New-WindowsShortcut `
        -ShortcutPath $ShortcutPath `
        -TargetPath $PowerShellPath `
        -Arguments $taskbarArguments `
        -WorkingDirectory $InstallRoot `
        -IconLocation $taskbarIcon `
        -Description 'Activate the current Codex or ChatGPT Desktop window without restarting it'
    Set-ShortcutAppUserModelProperties `
        -ShortcutPath $ShortcutPath `
        -AppUserModelId $AppUserModelId `
        -RelaunchCommand $taskbarRelaunchCommand `
        -RelaunchDisplayName 'ChatGPT' `
        -RelaunchIconResource "$taskbarIcon,0"
}

function Update-PinnedTaskbarChatGptShortcuts(
    [string]$RtlRuntime,
    [string]$TaskbarIcon,
    [string]$AppUserModelId
) {
    $pinnedTaskbarPath = Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar'
    if (-not (Test-Path -LiteralPath $pinnedTaskbarPath -PathType Container)) { return }

    $shell = New-Object -ComObject WScript.Shell
    try {
        foreach ($item in Get-ChildItem -LiteralPath $pinnedTaskbarPath -Filter '*.lnk' -File) {
            $shortcut = $shell.CreateShortcut($item.FullName)
            try {
                if (-not $shortcut.TargetPath) {
                    continue
                }
                $targetPath = Resolve-FullPath $shortcut.TargetPath
                $isLegacyRtlTarget = $targetPath -and $targetPath.Equals((Resolve-FullPath $RtlRuntime), [System.StringComparison]::OrdinalIgnoreCase)
                $isTaskbarActivator = $shortcut.Arguments -and $shortcut.Arguments.IndexOf($TaskbarActivatorPath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
                if (-not $isLegacyRtlTarget -and -not $isTaskbarActivator) {
                    continue
                }

                Set-ChatGptShortcutTarget $item.FullName $TaskbarIcon $AppUserModelId
                Write-Ok "Updated pinned ChatGPT shortcut: $($item.Name)"
            } finally {
                [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shortcut)
            }
        }
    } finally {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($shell)
    }
}

function New-CodexShortcuts(
    [string]$RtlAppDir,
    [string]$OriginalAppDir,
    [string]$RuntimeExecutableName,
    [string]$IconRelativePath,
    [string]$RtlAppUserModelId
) {
    $rtlIcon = if ($IconRelativePath) { Join-Path $RtlAppDir $IconRelativePath } else { $null }
    $originalIcon = if ($rtlIcon) { $rtlIcon } elseif ($IconRelativePath) { Join-Path $OriginalAppDir $IconRelativePath } else { $null }
    $launcherBaseArguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$LauncherScriptPath`""

    New-WindowsShortcut `
        -ShortcutPath $RtlShortcutPath `
        -TargetPath $PowerShellPath `
        -Arguments "$launcherBaseArguments -Variant Rtl" `
        -WorkingDirectory $InstallRoot `
        -IconLocation $rtlIcon `
        -Description 'Open Codex Desktop with local RTL patch and version guard'

    New-WindowsShortcut `
        -ShortcutPath $OriginalShortcutPath `
        -TargetPath $PowerShellPath `
        -Arguments "$launcherBaseArguments -Variant Original" `
        -WorkingDirectory $InstallRoot `
        -IconLocation $originalIcon `
        -Description 'Open original Codex through the Desktop-safe launcher'

    New-ChatGptShortcut $RtlAppDir $OriginalAppDir $RuntimeExecutableName $IconRelativePath $RtlAppUserModelId
}

function Get-InstalledRtlAppUserModelId {
    if (-not (Test-Path -LiteralPath $StatePath -PathType Leaf)) {
        return $TaskbarAppUserModelId
    }

    try {
        $state = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
        if ($state.rtlAppUserModelId -match '^[^!]+!App$') {
            return [string]$state.rtlAppUserModelId
        }
    } catch { }

    return $TaskbarAppUserModelId
}

function Remove-LegacyShortcuts {
    foreach ($shortcutPath in $LegacyShortcutPaths) {
        if (-not (Test-Path -LiteralPath $shortcutPath)) { continue }
        if ($DryRun) {
            Write-Host "DRY RUN remove legacy shortcut: $shortcutPath"
        } else {
            Remove-Item -LiteralPath $shortcutPath -Force
            Write-Ok "Removed legacy shortcut: $shortcutPath"
        }
    }
}

function Save-State(
    [object]$Package,
    [string]$SourceAppDir,
    [object]$WebviewArchive,
    [object]$AsarIntegrityResult,
    [object]$PackageIdentityResult
) {
    if ($DryRun) { return }
    New-Item -ItemType Directory -Force $InstallRoot | Out-Null
    $lastSelectedVariant = 'Rtl'
    if (Test-Path -LiteralPath $StatePath -PathType Leaf) {
        try {
            $previousState = Get-Content -LiteralPath $StatePath -Raw | ConvertFrom-Json
            if ($previousState.lastSelectedVariant -in @('Rtl', 'Original')) {
                $lastSelectedVariant = [string]$previousState.lastSelectedVariant
            }
        } catch { }
    }
    $patchedAsarRelativePath = [string]$WebviewArchive.RelativePath
    $state = [ordered]@{
        patchVersion = $PatchVersion
        installedAt = (Get-Date).ToString('o')
        packageName = $Package.Name
        packageVersion = [string]$Package.Version
        packageInstallLocation = $Package.InstallLocation
        sourceAppDir = $SourceAppDir
        targetAppDir = $TargetAppDir
        installerScriptPath = $ScriptPath
        repositoryDir = $ThisDir
        lastSelectedVariant = $lastSelectedVariant
        patchedAsarRelativePath = $patchedAsarRelativePath
        asarIntegrityAction = [string]$AsarIntegrityResult.action
        sourceAsarHeaderSha256 = [string]$AsarIntegrityResult.sourceAsarHeaderSha256
        patchedAsarHeaderSha256 = [string]$AsarIntegrityResult.patchedAsarHeaderSha256
        patchedAsarSha256 = (Get-FileHash -LiteralPath (Join-Path $TargetAppDir $patchedAsarRelativePath) -Algorithm SHA256).Hash
        rtlIdentityPackageName = [string]$PackageIdentityResult.packageName
        rtlIdentityPackageFullName = [string]$PackageIdentityResult.packageFullName
        rtlIdentityPackageFamilyName = [string]$PackageIdentityResult.packageFamilyName
        rtlAppUserModelId = [string]$PackageIdentityResult.appUserModelId
        rtlIdentityCertificateThumbprint = [string]$PackageIdentityResult.certificateThumbprint
    }
    $json = $state | ConvertTo-Json -Depth 5
    $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
    [System.IO.File]::WriteAllText($StatePath, $json + "`n", $utf8NoBom)
}

function Promote-StagedRtlCopy([string]$StagingDir, [string]$TargetDir, [string]$BackupDir) {
    Assert-UnderPath $StagingDir $InstallRoot
    Assert-UnderPath $TargetDir $InstallRoot
    Assert-UnderPath $BackupDir $InstallRoot

    if (Test-Path -LiteralPath $BackupDir) {
        Remove-ManagedDirectory $BackupDir $InstallRoot
    }

    $movedPrevious = $false
    try {
        if (Test-Path -LiteralPath $TargetDir) {
            Move-Item -LiteralPath $TargetDir -Destination $BackupDir -Force -ErrorAction Stop
            $movedPrevious = $true
        }
        Move-Item -LiteralPath $StagingDir -Destination $TargetDir -Force -ErrorAction Stop
    } catch {
        if ($movedPrevious -and (Test-Path -LiteralPath $BackupDir) -and (-not (Test-Path -LiteralPath $TargetDir))) {
            try {
                Move-Item -LiteralPath $BackupDir -Destination $TargetDir -Force -ErrorAction Stop
            } catch {
                Write-Warn "Failed to restore previous RTL copy from $BackupDir : $($_.Exception.Message)"
            }
        }
        throw
    }

    if (Test-Path -LiteralPath $BackupDir) {
        try {
            Remove-ManagedDirectory $BackupDir $InstallRoot
        } catch {
            Write-Warn "Could not remove backup directory $BackupDir : $($_.Exception.Message)"
        }
    }
}

$activeLogPath = if ($LogPath) { $LogPath } else { $DefaultLogPath }
$activeLogsDir = Split-Path -Parent $activeLogPath
$LastRebuildErrorPath = Join-Path $activeLogsDir 'last-rebuild-error.txt'
$transcriptStarted = $false

try {
    if (-not $DryRun) {
        New-Item -ItemType Directory -Force $activeLogsDir | Out-Null
        if (Test-Path -LiteralPath $LastRebuildErrorPath -PathType Leaf) {
            Remove-Item -LiteralPath $LastRebuildErrorPath -Force -ErrorAction SilentlyContinue
        }
        try {
            Start-Transcript -Path $activeLogPath -Force | Out-Null
            $transcriptStarted = $true
        } catch {
            Write-Warn "Could not start transcript at ${activeLogPath}: $($_.Exception.Message)"
        }
    }

    Write-Step 'Checking local patch file'
    Assert-LocalPatchFile
    Write-Ok "Using local patch: $PatchJsSource"
    Assert-LocalAsarIntegrityUpdater
    Write-Ok "Using ASAR integrity updater: $AsarIntegrityUpdaterSource"
    Assert-LocalPackageIdentityRegistrar
    Write-Ok "Using package identity registrar: $PackageIdentityRegistrarSource"
    Assert-LocalLauncherScript
    Write-Ok "Using local launcher script: $LauncherScriptSource"
    Assert-LocalTaskbarActivator
    Write-Ok "Using local taskbar activator: $TaskbarActivatorSource"

    if (-not $DryRun -and -not $InstallTaskbarShortcutOnly -and -not (Test-IsAdministrator)) {
        throw 'Administrator rights are required to install Codex RTL package identity. Open PowerShell as Administrator and rerun this command.'
    }

    Write-Step 'Finding installed Codex'
    $pkg = Get-CodexPackage
    $sourceAppDir = Join-Path $pkg.InstallLocation 'app'
    $sourceWebviewArchive = Resolve-CodexWebviewArchive $sourceAppDir
    $sourceRuntime = Resolve-CodexRuntimeExecutable $sourceAppDir
    $runtimeExecutableName = Split-Path -Leaf $sourceRuntime
    $runtimeIconRelativePath = Resolve-CodexRuntimeIconRelativePath $sourceAppDir
    Write-Ok "Found Codex $($pkg.Version)"
    Write-Host "Source: $sourceAppDir"
    Write-Host "Runtime: $runtimeExecutableName"
    Write-Host "Webview ASAR: $($sourceWebviewArchive.RelativePath) (subdir: '$($sourceWebviewArchive.WebviewSubdir)')"

    Assert-UnderPath $TargetAppDir $InstallRoot
    Assert-UnderPath $StagingAppDir $InstallRoot
    Assert-UnderPath $BackupAppDir $InstallRoot

    if ($InstallTaskbarShortcutOnly) {
        Write-Step 'Installing ChatGPT taskbar shortcut only'
        Install-TaskbarActivator
        New-ChatGptShortcut $TargetAppDir $sourceAppDir $runtimeExecutableName $runtimeIconRelativePath (Get-InstalledRtlAppUserModelId)
        if ($DryRun) {
            Write-Ok 'Taskbar shortcut dry run completed. No files were changed.'
        } else {
            Write-Ok 'ChatGPT taskbar shortcut is installed.'
        }
        return
    }

    Write-Step 'Checking tools'
    $npx = Get-NpxCommand
    Write-Ok "Using npx: $npx"

    $workAppDir = if ($DryRun) { $TargetAppDir } else { $StagingAppDir }
    if (-not $DryRun -and (Test-Path -LiteralPath $StagingAppDir)) {
        Remove-ManagedDirectory $StagingAppDir $InstallRoot
    }

    Write-Step 'Copying Codex to a local patchable folder'
    Write-Host "Target: $workAppDir"
    Invoke-RobocopyMirror $sourceAppDir $workAppDir

    Patch-Asar $workAppDir $npx $sourceWebviewArchive
    $stagingRuntime = Resolve-CodexRuntimeExecutable $workAppDir
    Write-Step 'Updating embedded ASAR integrity metadata'
    if ($DryRun) {
        Write-Host "DRY RUN update embedded ASAR integrity metadata in `"$stagingRuntime`" for `"$($sourceWebviewArchive.RelativePath)`""
        $asarIntegrityResult = [PSCustomObject]@{
            action = 'WouldInspect'
            asarRelativePath = $sourceWebviewArchive.RelativePath
            sourceAsarHeaderSha256 = ''
            patchedAsarHeaderSha256 = ''
        }
    } else {
        $asarIntegrityResult = & $AsarIntegrityUpdaterSource `
            -SourceAsarPath $sourceWebviewArchive.FullPath `
            -PatchedAsarPath (Join-Path $workAppDir $sourceWebviewArchive.RelativePath) `
            -RuntimeExecutablePath $stagingRuntime `
            -AsarRelativePath $sourceWebviewArchive.RelativePath
        Write-Ok "Embedded ASAR integrity action: $($asarIntegrityResult.action) ($($sourceWebviewArchive.RelativePath))"

        Write-Step 'Promoting staged RTL copy'
        Promote-StagedRtlCopy $StagingAppDir $TargetAppDir $BackupAppDir
    }

    $targetRuntime = Resolve-CodexRuntimeExecutable $TargetAppDir
    Write-Step 'Registering local package identity'
    if ($DryRun) {
        $packageIdentityResult = & $PackageIdentityRegistrarSource `
            -AppDirectory $TargetAppDir `
            -StateDirectory $InstallRoot `
            -DryRun
        Write-Ok "Package identity tools: $($packageIdentityResult.makeAppxPath); $($packageIdentityResult.signToolPath)"
    } else {
        $packageIdentityResult = & $PackageIdentityRegistrarSource `
            -AppDirectory $TargetAppDir `
            -StateDirectory $InstallRoot
        Write-Ok "Registered package identity: $($packageIdentityResult.appUserModelId)"
    }
    Install-LauncherScript
    Install-TaskbarActivator
    $shortcutAppUserModelId = if ($DryRun) { $TaskbarAppUserModelId } else { $packageIdentityResult.appUserModelId }
    New-CodexShortcuts $TargetAppDir $sourceAppDir $runtimeExecutableName $runtimeIconRelativePath $shortcutAppUserModelId
    Remove-LegacyShortcuts
    Save-State $pkg $sourceAppDir $sourceWebviewArchive $asarIntegrityResult $packageIdentityResult

    Write-Step 'Done'
    if ($DryRun) {
        Write-Ok 'Dry run completed. No files were changed.'
    } else {
        Write-Ok 'Codex RTL is installed.'
        Write-Host 'Desktop shortcuts: Codex RTL, Codex (Original), and ChatGPT'
        Write-Host 'Both shortcuts preserve unknown Codex processes and only stop recognized Desktop app processes.'
    }

    if ($Launch -and -not $DryRun) {
        Start-Process -FilePath $ExplorerPath -ArgumentList "shell:AppsFolder\$($packageIdentityResult.appUserModelId)"
    }
} catch {
    if (-not $DryRun) {
        if (Test-Path -LiteralPath $StagingAppDir) {
            try {
                Remove-ManagedDirectory $StagingAppDir $InstallRoot
            } catch {
                Write-Warn "Could not clean up staging directory $StagingAppDir : $($_.Exception.Message)"
            }
        }
        try {
            New-Item -ItemType Directory -Force $activeLogsDir | Out-Null
            $errorLines = @(
                "Timestamp: $((Get-Date).ToString('o'))"
                "Step: $script:CurrentStep"
                "Error: $($_.Exception.Message)"
                "Log: $activeLogPath"
            )
            $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
            [System.IO.File]::WriteAllText($LastRebuildErrorPath, ($errorLines -join [Environment]::NewLine) + "`n", $utf8NoBom)
        } catch {
            Write-Warn "Could not write rebuild error summary: $($_.Exception.Message)"
        }
        Write-Host "`nERROR [$script:CurrentStep]: $($_.Exception.Message)" -ForegroundColor Red
        Write-Host ($_ | Format-List * -Force | Out-String)
    }
    throw
} finally {
    if ($transcriptStarted) {
        try {
            Stop-Transcript | Out-Null
        } catch { }
    }
}
