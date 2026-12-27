param([string]$kind, [int]$x, [int]$y, [double]$at)
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class In {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  public static double Now() { return (DateTime.UtcNow - new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds; }
}
"@
[void][In]::SetProcessDPIAware()
if ($kind -eq 'click') { [void][In]::SetCursorPos($x, $y) }
[In]::mouse_event(0, 0, 0, 0, [UIntPtr]::Zero); [void][In]::Now()
[Console]::Out.WriteLine('READY'); [Console]::Out.Flush()
while ([In]::Now() -lt $at) { [Threading.Thread]::Sleep(1) }
$inv = [Globalization.CultureInfo]::InvariantCulture
if ($kind -eq 'click') { [In]::mouse_event(2,0,0,0,[UIntPtr]::Zero) } else { [In]::keybd_event(32,0,0,[UIntPtr]::Zero) }
[Console]::Out.WriteLine('POSTED ' + [In]::Now().ToString('F1', $inv))
Start-Sleep -Milliseconds 40
if ($kind -eq 'click') { [In]::mouse_event(4,0,0,0,[UIntPtr]::Zero) } else { [In]::keybd_event(32,0,2,[UIntPtr]::Zero) }
