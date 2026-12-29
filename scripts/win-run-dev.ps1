try {
    Add-Type -ErrorAction Stop -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class ZoraConsole {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GetStdHandle(int nStdHandle);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetConsoleMode(IntPtr handle, out uint mode);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool SetConsoleMode(IntPtr handle, uint mode);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr handle);
}
"@
    $handle = [ZoraConsole]::GetStdHandle(-10)
    [uint32]$mode = 0
    $opened = [IntPtr]::Zero
    try {
        if (-not [ZoraConsole]::GetConsoleMode($handle, [ref]$mode)) {
            $opened = [ZoraConsole]::CreateFileW('CONIN$', [uint32]3221225472, 3, [IntPtr]::Zero, 3, 0, [IntPtr]::Zero)
            if ($opened -eq [IntPtr]::new(-1) -or -not [ZoraConsole]::GetConsoleMode($opened, [ref]$mode)) {
                throw 'Unable to read console input mode.'
            }
            $handle = $opened
        }
        $newMode = ($mode -band (-bnot [uint32]0x0040)) -bor [uint32]0x0080
        if (-not [ZoraConsole]::SetConsoleMode($handle, $newMode)) {
            throw 'Unable to update console input mode.'
        }
    } finally {
        if ($opened -ne [IntPtr]::Zero -and $opened -ne [IntPtr]::new(-1)) {
            [void][ZoraConsole]::CloseHandle($opened)
        }
    }
} catch {
    Write-Warning "Could not disable QuickEdit: $_"
}
& pnpm.cmd dev
exit $LASTEXITCODE
