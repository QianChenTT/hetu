# Diagnostic, never merged: whether Electron's single-instance lock alone keeps a second hetu off a data folder when
# another Windows user starts it. hetu.lock is taken away before each second start, so boot would let it in. The two
# users live and end with the runner
$ErrorActionPreference = 'Continue'
$root = 'C:\two-users'
New-Item -ItemType Directory -Force $root | Out-Null
Copy-Item -Recurse dist-package\driven\win-unpacked "$root\app"
icacls $root /grant '*S-1-1-0:(OI)(CI)F' /T /Q | Out-Null
$word = 'P' + [guid]::NewGuid().ToString('N').Substring(0, 9) + '!a'
foreach ($u in 'hetuplain', 'hetutask') { net user $u $word /add | Out-Null }
net localgroup Administrators hetutask /add | Out-Null
foreach ($u in 'hetuplain', 'hetutask') { if (-not (Get-LocalUser $u -ErrorAction SilentlyContinue)) { Write-Output "no user $u, nothing is shown"; exit 1 } }
$cred = New-Object pscredential("$env:COMPUTERNAME\hetuplain", (ConvertTo-SecureString $word -AsPlainText -Force))

function Wrapper($name, $data) {
  $file = "$root\$name.cmd"
  @"
@echo off
set HETU_DATA_DIR=$data
set HETU_QUIET_WINDOWS=hidden
"$root\app\hetu.exe" > "$root\$name.out" 2>&1
> "$root\$name.code" echo %ERRORLEVEL%
"@ | Set-Content -Encoding ascii $file
  $file
}
function Hetus { Get-CimInstance Win32_Process -Filter "Name='hetu.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner; "$($o.User) session $($_.SessionId) pid $($_.ProcessId)" } }
function Boots($data) { @(Get-ChildItem "$data\events" -Filter *.jsonl -ErrorAction SilentlyContinue | Get-Content | Select-String '"core.ready"').Count }
function End { taskkill /im hetu.exe /T /F 2>&1 | Out-Null; Start-Sleep 4 }
function StartAs($who, $name, $data) {
  $cmd = Wrapper $name $data
  if ($who -eq 'same') { Start-Process cmd.exe -ArgumentList "/c $cmd" -WindowStyle Hidden }
  if ($who -eq 'plain') { Start-Process cmd.exe -ArgumentList "/c $cmd" -Credential $cred -LoadUserProfile -WorkingDirectory $root -WindowStyle Hidden }
  if ($who -eq 'task') {
    schtasks /create /f /tn $name /ru hetutask /rp $word /sc once /st 23:59 /tr "cmd /c $cmd" /rl highest | Out-Null
    schtasks /run /tn $name | Out-Null
  }
}
function Tell($what, $name, $data, $before) {
  $code = if (Test-Path "$root\$name.code") { "ended with $((Get-Content "$root\$name.code").Trim())" } else { 'still runs' }
  $lock = if (Test-Path "$data\hetu.lock") { "hetu.lock names $(Get-Content "$data\hetu.lock")" } else { 'no hetu.lock' }
  Write-Output "${what}: $code | $lock | starts ready in the log $before -> $(Boots $data) | running: $((Hetus) -join '; ')"
  if (Test-Path "$root\$name.out") { Get-Content "$root\$name.out" -TotalCount 4 | ForEach-Object { "    $_" } }
}
Write-Output "the runner is $env:USERNAME in session $((Get-Process -Id $PID).SessionId)"
foreach ($who in 'same', 'plain', 'task') {
  $data = "$root\alone-$who"; New-Item -ItemType Directory $data | Out-Null
  if ($who -ne 'same') { StartAs $who "alone-$who" $data; Start-Sleep 20; Tell "control, $who alone" "alone-$who" $data 0; End }
  # Both ways about: the runner's hetu first, then the other's
  $data = "$root\beside-$who"; New-Item -ItemType Directory $data | Out-Null
  StartAs 'same' "first-$who" $data; Start-Sleep 20
  Tell "first, before $who" "first-$who" $data 0
  Remove-Item "$data\hetu.lock"
  $n = Boots $data
  StartAs $who "second-$who" $data; Start-Sleep 20
  Tell "SECOND, $who beside the first" "second-$who" $data $n
  End
  $n = Boots $data
  StartAs $who "after-$who" $data; Start-Sleep 20
  Tell "$who after the first was killed" "after-$who" $data $n
  End
}
# The folder reached by another spelling, as a share: another path to the same files
$data = "$root\share"; New-Item -ItemType Directory $data | Out-Null
net share hetuprobe=$root /grant:Everyone,FULL | Out-Null
StartAs 'same' 'first-share' $data; Start-Sleep 20
Tell 'first, before the share' 'first-share' $data 0
Remove-Item "$data\hetu.lock"
$n = Boots $data
StartAs 'same' 'second-share' "\\localhost\hetuprobe\share"; Start-Sleep 20
Tell 'SECOND, by a share path to the folder' 'second-share' $data $n
End
net share hetuprobe /delete /y | Out-Null
foreach ($u in 'hetuplain', 'hetutask') { net user $u /delete | Out-Null }
exit 0
