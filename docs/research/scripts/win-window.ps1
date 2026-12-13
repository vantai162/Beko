# Helper điều khiển cửa sổ thật trên Windows (User32 + WinForms) qua stdin/stdout cho lab hành vi tab ẩn.
# Không dùng DevTools Protocol để tránh ảnh hưởng heuristic "DevTools attached" của Chrome/Edge.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class BekoWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
    [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);

    public static void RaiseAndFocus(IntPtr hWnd) {
        ShowWindow(hWnd, 9);
        SetWindowPos(hWnd, new IntPtr(-1), 0, 0, 0, 0, 0x0043); // HWND_TOPMOST | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW
        SetWindowPos(hWnd, new IntPtr(-2), 0, 0, 0, 0, 0x0043); // HWND_NOTOPMOST
        ForceForeground(hWnd);
    }

    public static void ForceForeground(IntPtr hWnd) {
        IntPtr fg = GetForegroundWindow();
        if (fg == hWnd) return;
        uint dummy;
        uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
        uint targetThread = GetWindowThreadProcessId(hWnd, out dummy);
        uint curThread = GetCurrentThreadId();
        bool attachedFg = (fgThread != 0 && fgThread != curThread) && AttachThreadInput(curThread, fgThread, true);
        bool attachedTarget = (targetThread != 0 && targetThread != curThread && targetThread != fgThread) && AttachThreadInput(curThread, targetThread, true);
        BringWindowToTop(hWnd);
        SetForegroundWindow(hWnd);
        if (attachedTarget) AttachThreadInput(curThread, targetThread, false);
        if (attachedFg) AttachThreadInput(curThread, fgThread, false);
    }

    public static IntPtr FindBrowserWindow(HashSet<uint> pids, string titleHint) {
        IntPtr found = IntPtr.Zero;
        EnumWindows((hWnd, lParam) => {
            if (!IsWindowVisible(hWnd)) return true;
            uint pid;
            GetWindowThreadProcessId(hWnd, out pid);
            if (!pids.Contains(pid)) return true;
            var cls = new StringBuilder(128);
            GetClassName(hWnd, cls, cls.Capacity);
            if (cls.ToString() != "Chrome_WidgetWin_1") return true;
            var title = new StringBuilder(512);
            GetWindowText(hWnd, title, title.Capacity);
            string t = title.ToString();
            if (string.IsNullOrEmpty(t)) return true;
            RECT r;
            if (!GetWindowRect(hWnd, out r) || (r.Right - r.Left) < 100 || (r.Bottom - r.Top) < 100) return true;
            if (string.IsNullOrEmpty(titleHint)) {
                found = hWnd;
                return false;
            }
            if (t.Contains(titleHint)) {
                found = hWnd;
                return false;
            }
            return true;
        }, IntPtr.Zero);
        return found;
    }

    public static void SendCtrlKey(byte vk) {
        const uint KEYEVENTF_KEYUP = 0x0002;
        const byte VK_LCONTROL = 0xA2;
        byte scCtrl = (byte)MapVirtualKey(VK_LCONTROL, 0);
        byte scKey = (byte)MapVirtualKey(vk, 0);
        keybd_event(VK_LCONTROL, scCtrl, 0, UIntPtr.Zero);
        keybd_event(vk, scKey, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(50);
        keybd_event(vk, scKey, KEYEVENTF_KEYUP, UIntPtr.Zero);
        keybd_event(VK_LCONTROL, scCtrl, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    public static void ClickAt(int x, int y) {
        const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        const uint MOUSEEVENTF_LEFTUP = 0x0004;
        SetCursorPos(x, y);
        System.Threading.Thread.Sleep(25);
        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(25);
        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, UIntPtr.Zero);
    }
}
"@

function Get-ProcessTreePids([uint32]$RootPid) {
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
    $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
    $queue = New-Object 'System.Collections.Generic.Queue[uint32]'
    $null = $set.Add($RootPid)
    $queue.Enqueue($RootPid)
    while ($queue.Count -gt 0) {
        $cur = $queue.Dequeue()
        foreach ($p in $all) {
            if ([uint32]$p.ParentProcessId -eq $cur -and $set.Add([uint32]$p.ProcessId)) {
                $queue.Enqueue([uint32]$p.ProcessId)
            }
        }
    }
    return $set
}

$coverForm = New-Object System.Windows.Forms.Form
$coverForm.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
$coverForm.BackColor = [System.Drawing.Color]::FromArgb(32, 32, 36)
$coverForm.ShowInTaskbar = $false
$coverForm.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
$coverForm.Text = "BekoOcclusionCover"
$label = New-Object System.Windows.Forms.Label
$label.Text = "Beko Native Occlusion Cover Window"
$label.ForeColor = [System.Drawing.Color]::White
$label.AutoSize = $true
$label.Location = New-Object System.Drawing.Point(20, 20)
$coverForm.Controls.Add($label)

function Pump-Events {
    [System.Windows.Forms.Application]::DoEvents()
}

Write-Output "READY"
[Console]::Out.Flush()

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $parts = $line.Trim() -split '\s+'
    $cmd = $parts[0]
    try {
        switch ($cmd) {
            "FIND" {
                $rootPid = [uint32]$parts[1]
                $hint = if ($parts.Length -ge 3) { $parts[2] } else { "" }
                $pids = Get-ProcessTreePids $rootPid
                $hwnd = [BekoWin32]::FindBrowserWindow($pids, $hint)
                Write-Output "OK $($hwnd.ToInt64())"
            }
            "FIND_EXE" {
                $exe = $parts[1]
                $hint = if ($parts.Length -ge 3) { $parts[2] } else { "" }
                $procs = Get-CimInstance Win32_Process | Where-Object { $_.Name -ieq $exe }
                $set = New-Object 'System.Collections.Generic.HashSet[uint32]'
                foreach ($p in $procs) { $null = $set.Add([uint32]$p.ProcessId) }
                $hwnd = [BekoWin32]::FindBrowserWindow($set, $hint)
                Write-Output "OK $($hwnd.ToInt64())"
            }
            "RECT" {
                $hwnd = [IntPtr][int64]$parts[1]
                $r = New-Object BekoWin32+RECT
                $null = [BekoWin32]::GetWindowRect($hwnd, [ref]$r)
                Write-Output "OK $($r.Left) $($r.Top) $($r.Right - $r.Left) $($r.Bottom - $r.Top)"
            }
            "INFO" {
                $hwnd = [IntPtr][int64]$parts[1]
                $sb = New-Object System.Text.StringBuilder 512
                $null = [BekoWin32]::GetWindowText($hwnd, $sb, $sb.Capacity)
                $fg = [BekoWin32]::GetForegroundWindow()
                $fgSb = New-Object System.Text.StringBuilder 512
                $null = [BekoWin32]::GetWindowText($fg, $fgSb, $fgSb.Capacity)
                $iconic = [BekoWin32]::IsIconic($hwnd)
                $vis = [BekoWin32]::IsWindowVisible($hwnd)
                $rH = New-Object BekoWin32+RECT
                $null = [BekoWin32]::GetWindowRect($hwnd, [ref]$rH)
                $rF = New-Object BekoWin32+RECT
                $null = [BekoWin32]::GetWindowRect($fg, [ref]$rF)
                $fgTop = (([BekoWin32]::GetWindowLong($fg, -20) -band 8) -ne 0)
                Write-Output "OK iconic=$iconic vis=$vis rect=$($rH.Left),$($rH.Top)-$($rH.Right),$($rH.Bottom) fgRect=$($rF.Left),$($rF.Top)-$($rF.Right),$($rF.Bottom) fgTopmost=$fgTop title=[$($sb.ToString())] fgTitle=[$($fgSb.ToString())]"
            }
            "COVER_FULL" {
                $hwnd = [IntPtr][int64]$parts[1]
                $r = New-Object BekoWin32+RECT
                $null = [BekoWin32]::GetWindowRect($hwnd, [ref]$r)
                $pad = 12
                $cx = $r.Left - $pad
                $cy = $r.Top - $pad
                $cw = ($r.Right - $r.Left) + 2 * $pad
                $ch = ($r.Bottom - $r.Top) + 2 * $pad
                $coverForm.SetBounds($cx, $cy, $cw, $ch)
                $coverForm.TopMost = $true
                if (-not $coverForm.Visible) { $coverForm.Show() }
                Pump-Events
                $coverForm.BringToFront()
                $coverForm.Refresh()
                $null = [BekoWin32]::SetWindowPos($coverForm.Handle, [IntPtr](-1), $cx, $cy, $cw, $ch, 0x0040)
                [BekoWin32]::ForceForeground($coverForm.Handle)
                Pump-Events
                Start-Sleep -Milliseconds 20
                $coverForm.Refresh()
                Pump-Events
                Write-Output "OK"
            }
            "COVER_PARTIAL" {
                $hwnd = [IntPtr][int64]$parts[1]
                $r = New-Object BekoWin32+RECT
                $null = [BekoWin32]::GetWindowRect($hwnd, [ref]$r)
                $w = [Math]::Max(100, ($r.Right - $r.Left) - 200)
                $h = ($r.Bottom - $r.Top) + 20
                $coverForm.SetBounds($r.Left - 10, $r.Top - 10, $w, $h)
                $coverForm.TopMost = $true
                if (-not $coverForm.Visible) { $coverForm.Show() }
                Pump-Events
                $coverForm.BringToFront()
                $coverForm.Refresh()
                $null = [BekoWin32]::SetWindowPos($coverForm.Handle, [IntPtr](-1), $r.Left - 10, $r.Top - 10, $w, $h, 0x0040)
                [BekoWin32]::ForceForeground($coverForm.Handle)
                Pump-Events
                Start-Sleep -Milliseconds 20
                $coverForm.Refresh()
                Pump-Events
                Write-Output "OK"
            }
            "UNFOCUS_BESIDE" {
                $hwnd = [IntPtr][int64]$parts[1]
                $r = New-Object BekoWin32+RECT
                $null = [BekoWin32]::GetWindowRect($hwnd, [ref]$r)
                $coverForm.TopMost = $false
                if (-not $coverForm.Visible) { $coverForm.Show() }
                $coverForm.SetBounds($r.Right + 20, $r.Top, 360, 260)
                $null = [BekoWin32]::SetWindowPos($coverForm.Handle, [IntPtr]::Zero, $r.Right + 20, $r.Top, 360, 260, 0x0040)
                [BekoWin32]::ForceForeground($coverForm.Handle)
                Pump-Events
                Write-Output "OK"
            }
            "COVER_HIDE" {
                if ($parts.Length -ge 2) {
                    $hwnd = [IntPtr][int64]$parts[1]
                    [BekoWin32]::RaiseAndFocus($hwnd)
                }
                $coverForm.TopMost = $false
                $coverForm.Hide()
                Pump-Events
                Start-Sleep -Milliseconds 30
                Pump-Events
                if ($parts.Length -ge 2) {
                    $hwnd = [IntPtr][int64]$parts[1]
                    [BekoWin32]::RaiseAndFocus($hwnd)
                }
                Write-Output "OK"
            }
            "MINIMIZE" {
                $hwnd = [IntPtr][int64]$parts[1]
                $null = [BekoWin32]::ShowWindow($hwnd, 6)
                Write-Output "OK"
            }
            "RESTORE" {
                $hwnd = [IntPtr][int64]$parts[1]
                [BekoWin32]::RaiseAndFocus($hwnd)
                for ($i = 0; $i -lt 20 -and [BekoWin32]::IsIconic($hwnd); $i++) {
                    Start-Sleep -Milliseconds 30
                }
                [BekoWin32]::ForceForeground($hwnd)
                Write-Output "OK"
            }
            "FOCUS" {
                $hwnd = [IntPtr][int64]$parts[1]
                [BekoWin32]::RaiseAndFocus($hwnd)
                Write-Output "OK"
            }
            "CTRL_KEY" {
                $hwnd = [IntPtr][int64]$parts[1]
                $vk = [byte][int]$parts[2]
                for ($try = 0; $try -lt 6; $try++) {
                    if ([BekoWin32]::IsIconic($hwnd)) { $null = [BekoWin32]::ShowWindow($hwnd, 9) }
                    [BekoWin32]::ForceForeground($hwnd)
                    Start-Sleep -Milliseconds 60
                    if ([BekoWin32]::GetForegroundWindow() -eq $hwnd) { break }
                    [BekoWin32]::RaiseAndFocus($hwnd)
                    Start-Sleep -Milliseconds 60
                }
                Start-Sleep -Milliseconds 80
                [BekoWin32]::SendCtrlKey($vk)
                $fgMatch = ([BekoWin32]::GetForegroundWindow() -eq $hwnd)
                Write-Output "OK fg=$fgMatch"
            }
            "CLICK" {
                $hwnd = [IntPtr][int64]$parts[1]
                $x = [int]$parts[2]
                $y = [int]$parts[3]
                [BekoWin32]::ForceForeground($hwnd)
                Start-Sleep -Milliseconds 60
                [BekoWin32]::ClickAt($x, $y)
                Write-Output "OK"
            }
            "QUIT" {
                $coverForm.Close()
                Write-Output "OK"
                break
            }
            default {
                Write-Output "ERR unknown command $cmd"
            }
        }
    } catch {
        Write-Output "ERR $($_.Exception.Message)"
    }
    [Console]::Out.Flush()
}
