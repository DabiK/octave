# The hosted runner uses an elevated token whose default owner is Administrators.
# Reproduce the per-user file ownership of a normal interactive shell for this step
# and its children only. Never change system policy or any existing file/ACL.
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') { throw 'Hosted Windows CI only.' }
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;
public static class CiFileOwner {
    [DllImport("advapi32.dll", SetLastError=true)]
    static extern bool SetTokenInformation(SafeAccessTokenHandle token, int infoClass, ref IntPtr owner, int size);
    public static void UseCurrentUser() {
        using (var identity = WindowsIdentity.GetCurrent(TokenAccessLevels.Query | TokenAccessLevels.AdjustDefault)) {
            if (identity.User.Equals(identity.Owner)) return;
            var sid = new byte[identity.User.BinaryLength];
            identity.User.GetBinaryForm(sid, 0);
            var data = GCHandle.Alloc(sid, GCHandleType.Pinned);
            try {
                var owner = data.AddrOfPinnedObject();
                if (!SetTokenInformation(identity.AccessToken, 4 /* TokenOwner */, ref owner, IntPtr.Size))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
            } finally { data.Free(); }
        }
    }
}
'@
[CiFileOwner]::UseCurrentUser()
$testFile = New-TemporaryFile
try {
    $owner = (Get-Acl -LiteralPath $testFile.FullName).GetOwner([Security.Principal.SecurityIdentifier])
    if (-not $owner.Equals([Security.Principal.WindowsIdentity]::GetCurrent().User)) { throw 'Expected per-user ownership' }
} finally { Remove-Item -LiteralPath $testFile.FullName }
