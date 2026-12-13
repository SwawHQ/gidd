param([ValidateSet('','node','bun','js')][string]$Unavailable = '', [switch]$CheckNode)
$ErrorActionPreference = 'Stop'
if ($Unavailable -eq 'js') {
    # Set the redirected stream encoding without changing the console code page.
    if ([Console]::IsErrorRedirected) {
        [Console]::SetError([IO.StreamWriter]::new([Console]::OpenStandardError(), [Text.UTF8Encoding]::new($false)))
    }
    $ensure = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../tools.ensure.cmd'))
    [Console]::Error.WriteLine('GIDD: runtime_unavailable. Run tools.ensure.cmd ("' + $ensure + '") to prepare a JS runtime before using gidd.')
    [Console]::Error.WriteLine('  Setup: Reuse usable tools from PATH or existing GIDD installations.')
    [Console]::Error.WriteLine('  Download: If no usable version is available, download and set up a portable version.')
    [Console]::Error.WriteLine('  Directory: "' + (Join-Path $env:USERPROFILE '.agents/skills.tools/gidd') + '"')
    [Console]::Error.Flush()
    exit 2
}
$env:PSModulePath = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/Modules'
foreach ($file in @('_process.ps1','_managed.ps1','_tools.ps1','_bootstrap.ps1')) {
    . (Join-Path $PSScriptRoot "lib/$file")
}
$runtimeRoot = Join-Path $env:USERPROFILE '.agents/skills.tools/gidd'
function Get-PreparedRuntimeStatus([string]$Name, [switch]$LocalOnly) {
    $candidate = Get-GiddBoundRuntime $runtimeRoot -Runtime $Name
    if (-not $candidate) { return 'invalid' }
    $path = $candidate.details.path
    if ($LocalOnly) {
        # Reject UNC paths before querying the drive or starting the executable.
        if ($path -notmatch '^[A-Za-z]:[\\/]') { return 'nonlocal' }
        $drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
        if ($drive.DriveType -notin @('Fixed','Removable','CDRom','Ram')) { return 'nonlocal' }
        # Walk from the drive down. Looking up the leaf first could follow a
        # directory link to a share. The executable itself can also be a link.
        $prefix = $drive.Name
        try {
            foreach ($part in $path.Substring($prefix.Length).Split([char[]]'\/')) {
                $prefix = [IO.Path]::Combine($prefix, $part)
                if ([IO.File]::GetAttributes($prefix) -band [IO.FileAttributes]::ReparsePoint) { return 'nonlocal' }
            }
        } catch [IO.IOException], [UnauthorizedAccessException] { return 'invalid' }
    }
    if ((Invoke-GiddRuntimeCompatibility $path $Name).status -eq 'compatible') { return 'ready' }
    return 'invalid'
}

if ($CheckNode) {
    # Let doctor distinguish a broken runtime policy from an invalid launcher.
    Get-PreparedRuntimeStatus 'node' -LocalOnly
    exit 0
}
function Test-PreparedRuntime([string]$Name) {
    try { return (Get-PreparedRuntimeStatus $Name) -eq 'ready' }
    catch { return $false }
}
if (-not $Unavailable) {
    if (Test-PreparedRuntime 'node') { exit 0 }
    [Console]::Error.WriteLine('GIDD: runtime_unavailable. Run tools.ensure.cmd node to repair Node.js for tool forwarding.')
    $Unavailable = 'node'
}
$other = if ($Unavailable -eq 'node') { 'bun' } else { 'node' }
if (Test-PreparedRuntime $other) {
    $command = if ($other -eq 'node') { 'gidd node' } else { 'bun.link.cmd directly' }
    [Console]::Error.WriteLine("  ${other}: available. Use $command.")
}
exit 2
