# Installs the setup silently for this account as a person would, runs the installed checks, updates over it and removes
# it again. CI and the release run it from the repository's root, each with the setup it built
param([Parameter(Mandatory)] [string] $SetupPath)
$ErrorActionPreference = 'Stop'

$setup = Get-Item $SetupPath
$dir = Join-Path $env:LOCALAPPDATA 'Programs\hetu'
$guid = node -e "import('./core/build/package.ts').then(m => console.log(m.INSTALL_GUID))"
if ($guid -notmatch '^[0-9a-f-]{36}$') { throw "no install id read: $guid" }
$made = @(
  $dir,
  "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid",
  "HKCU:\Software\$guid",
  (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\hetu.lnk')
)
$desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'hetu.lnk'
# Each process of the setup, the uninstaller or hetu with its command line and the text of its windows, so a phase
# that hangs shows what it waits on, a message box among them. NSIS keeps no log of its own
function Show-Waiting {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class WindowTexts {
  delegate bool Visit(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Visit visit, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wide, StringBuilder text, uint flags, uint ms, out IntPtr result);
  static string Text(IntPtr window) {
    var text = new StringBuilder(2048);
    IntPtr result;
    SendMessageTimeout(window, 0x000D, (IntPtr)text.Capacity, text, 2, 2000, out result);
    return text.ToString();
  }
  public static List<string> Of(uint pid) {
    var lines = new List<string>();
    EnumWindows((window, data) => {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != pid) return true;
      lines.Add("window: " + Text(window));
      EnumChildWindows(window, (child, more) => { var text = Text(child); if (text.Length > 0) lines.Add("  " + text); return true; }, IntPtr.Zero);
      return true;
    }, IntPtr.Zero);
    return lines;
  }
}
'@
  Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'hetu|uninstall|^Un_|^Au_' } | ForEach-Object {
    Write-Host "process $($_.ProcessId), parent $($_.ParentProcessId): $($_.CommandLine)"
    foreach ($line in [WindowTexts]::Of([uint32] $_.ProcessId)) { Write-Host "  $line" }
  }
}
# Each phase ends within its own time limit, the waiting processes shown when it doesn't
function Invoke-Phase([string] $phase, [string] $file, [string[]] $arguments, [int] $expected) {
  Write-Host "$(Get-Date -Format o) $phase"
  $run = Start-Process $file -ArgumentList $arguments -PassThru
  # Holding the handle keeps the exit code readable once the process is gone
  $null = $run.Handle
  if (-not $run.WaitForExit(120000)) {
    Write-Host "$(Get-Date -Format o) $phase still running after 120 s"
    Show-Waiting
    throw "$phase timed out"
  }
  Write-Host "$(Get-Date -Format o) $phase ended with $($run.ExitCode)"
  if ($run.ExitCode -ne $expected) { throw "$phase ended with $($run.ExitCode), not $expected" }
}
Invoke-Phase "refused install: $($setup.Name) /S /allusers" $setup.FullName @('/S', '/allusers') 740
if ((Test-Path $dir) -or (Test-Path (Join-Path $env:ProgramFiles 'hetu'))) { throw 'the refused install left a folder' }
# /D= names another folder and the setup installs to its own all the same. .onInit's SetOutPath makes the folder
# /D= names before the include's hook runs, so it may stay behind, empty
$elsewhere = Join-Path $env:RUNNER_TEMP 'hetu-elsewhere'
Invoke-Phase "install: $($setup.Name) /S /D=$elsewhere" $setup.FullName @('/S', "/D=$elsewhere") 0
if (@(Get-ChildItem $elsewhere -Recurse -Force -ErrorAction SilentlyContinue).Count -gt 0) { throw "the install put files in $elsewhere" }
if (-not (Test-Path (Join-Path $dir 'hetu.exe'))) { throw "the install isn't in $dir" }
$env:HETU_INSTALLED = $dir
$env:HETU_SETUP = $setup.FullName
Write-Output "$(Get-Date -Format o) installed suite: starting"
npm run test:installed -w hetu-core
Write-Output "$(Get-Date -Format o) installed suite ended with $LASTEXITCODE"
if ($LASTEXITCODE -ne 0) { throw 'the installed checks failed' }
# Run in place with _?=, so the exit code is the uninstaller's own and not that of the copy it starts from temp
$uninstaller = Join-Path $dir 'Uninstall hetu.exe'
Invoke-Phase 'refused uninstall: Uninstall hetu.exe /S /allusers' $uninstaller @('/S', '/allusers', "_?=$dir") 740
if (-not (Test-Path (Join-Path $dir 'hetu.exe'))) { throw 'the refused uninstall removed hetu.exe' }
# The same setup again is an update: the older uninstaller runs with --updated and keeps the desktop shortcut
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($desktopLink)
$link.TargetPath = Join-Path $dir 'hetu.exe'
$link.Save()
# What the update's uninstall of the older version reads
Write-Host "InstallLocation: $((Get-ItemProperty "HKCU:\Software\$guid").InstallLocation)"
Write-Host "UninstallString: $((Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid").UninstallString)"
Invoke-Phase "update: $($setup.Name) /S" $setup.FullName @('/S') 0
foreach ($path in $made + $desktopLink) { if (-not (Test-Path $path)) { throw "the update left no $path" } }
Invoke-Phase 'uninstall: Uninstall hetu.exe /S' $uninstaller @('/S') 0
# The uninstaller goes on from a copy in temp and removes the registry keys after the folder
$deadline = (Get-Date).AddMinutes(1)
while (($made + $desktopLink | Where-Object { Test-Path $_ }) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }
$left = @($made + $desktopLink | Where-Object { Test-Path $_ })
if ($left.Count -gt 0) {
  Show-Waiting
  throw "the uninstall left $($left -join ', ')"
}
