[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;using System.Runtime.InteropServices;
public static class VesperCredential {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public struct CREDENTIAL {public uint Flags; public uint Type; public string TargetName;public string Comment;public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;public uint CredentialBlobSize;public IntPtr CredentialBlob;public uint Persist;public uint AttributeCount;public IntPtr Attributes;public string TargetAlias;public string UserName;}
 [DllImport("advapi32.dll",EntryPoint="CredWriteW",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool Write(ref CREDENTIAL value,uint flags);
 [DllImport("advapi32.dll",EntryPoint="CredReadW",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool Read(string target,uint type,uint flags,out IntPtr value);
 [DllImport("advapi32.dll",EntryPoint="CredDeleteW",CharSet=CharSet.Unicode,SetLastError=true)] public static extern bool Delete(string target,uint type,uint flags);
 [DllImport("advapi32.dll")] public static extern void CredFree(IntPtr value);
}
'@
try {
 $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
 $target = 'Vesper/' + $request.provider
 if ($request.action -eq 'set') {
  $bytes = [Text.Encoding]::Unicode.GetBytes([string]$request.value)
  $memory = [Runtime.InteropServices.Marshal]::AllocCoTaskMem($bytes.Length + 2)
  try {
   [Runtime.InteropServices.Marshal]::Copy($bytes,0,$memory,$bytes.Length)
   [Runtime.InteropServices.Marshal]::WriteInt16($memory,$bytes.Length,0)
   $credential = New-Object VesperCredential+CREDENTIAL
   $credential.Type=1;$credential.TargetName=$target;$credential.CredentialBlobSize=$bytes.Length;$credential.CredentialBlob=$memory;$credential.Persist=2;$credential.UserName='Vesper'
   @{ok=[VesperCredential]::Write([ref]$credential,0)} | ConvertTo-Json -Compress
  } finally {[Runtime.InteropServices.Marshal]::ZeroFreeCoTaskMemUnicode($memory)}
 } elseif ($request.action -eq 'get') {
  $memory=[IntPtr]::Zero
  if ([VesperCredential]::Read($target,1,0,[ref]$memory)) {
   try {$credential=[Runtime.InteropServices.Marshal]::PtrToStructure($memory,[type][VesperCredential+CREDENTIAL]);@{ok=$true;value=[Runtime.InteropServices.Marshal]::PtrToStringUni($credential.CredentialBlob,$credential.CredentialBlobSize/2)}|ConvertTo-Json -Compress} finally {[VesperCredential]::CredFree($memory)}
  } else {@{ok=$false}|ConvertTo-Json -Compress}
 } else {[void][VesperCredential]::Delete($target,1,0);@{ok=$true}|ConvertTo-Json -Compress}
} catch {@{ok=$false}|ConvertTo-Json -Compress;exit 1}
