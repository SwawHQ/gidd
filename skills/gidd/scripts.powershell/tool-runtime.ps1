param([ValidateSet('','node','bun','js')][string]$Unavailable = '')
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
function Test-PreparedRuntime([string]$Name) {
    try {
        $candidate = Get-GiddBoundRuntime $runtimeRoot -Runtime $Name
        return $candidate -and (Invoke-GiddRuntimeCompatibility $candidate.details.path $Name).status -eq 'compatible'
    } catch { return $false }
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
