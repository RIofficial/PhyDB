[CmdletBinding()]
param([string]$ElectronDist)

$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
    $builderArgs = @('--win', 'nsis', 'portable', '--x64', '--publish', 'never')
    if ($ElectronDist) {
        $resolved = (Resolve-Path -LiteralPath $ElectronDist).Path
        if (-not (Test-Path -LiteralPath (Join-Path $resolved 'electron.exe') -PathType Leaf)) {
            throw 'ElectronDist must contain an unpacked Windows x64 electron.exe.'
        }
        $builderArgs += "--config.electronDist=$resolved"
    }

    $env:CSC_IDENTITY_AUTO_DISCOVERY = 'false'
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Studio build failed.' }
    & ./node_modules/.bin/electron-builder.cmd @builderArgs
    if ($LASTEXITCODE -ne 0) { throw 'Windows packaging failed.' }
} finally {
    Pop-Location
}
