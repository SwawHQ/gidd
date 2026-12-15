# The command entry reaches this message only when neither runtime is prepared.
$ErrorActionPreference = 'Stop'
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
