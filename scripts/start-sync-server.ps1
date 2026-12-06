[CmdletBinding(DefaultParameterSetName='Run')]
param(
    [string]$DataDir = '',
    [ValidateRange(1, 65535)][int]$Port = 18765,
    [Parameter(Mandatory, ParameterSetName='Install')][switch]$InstallStartup,
    [Parameter(Mandatory, ParameterSetName='Uninstall')][switch]$UninstallStartup
)

$ErrorActionPreference = 'Stop'
$scriptRoot = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if ([string]::IsNullOrWhiteSpace($DataDir)) {
    $DataDir = Join-Path $scriptRoot '..\..\数据'
}
$projectDir = [IO.Path]::GetFullPath((Join-Path $scriptRoot '..'))
$dataPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($DataDir)

if ($UninstallStartup -or $InstallStartup) {
    $startupDir = [Environment]::GetFolderPath('Startup')
    if ([string]::IsNullOrWhiteSpace($startupDir)) {
        throw '无法获取当前用户的 Windows 启动目录。'
    }
    $shortcutPath = Join-Path $startupDir '送货单发票同步服务.lnk'

    if ($UninstallStartup) {
        if (Test-Path -LiteralPath $shortcutPath) { Remove-Item -LiteralPath $shortcutPath }
        Write-Host '已取消登录 Windows 时启动同步服务。'
        return
    }

    $scriptPath = if ($PSCommandPath) { $PSCommandPath } else { $MyInvocation.MyCommand.Path }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
    $shortcut.TargetPath = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
    $shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -DataDir "{1}" -Port {2}' -f $scriptPath, (Join-Path $dataPath '.'), $Port
    $shortcut.WorkingDirectory = $projectDir
    $shortcut.WindowStyle = 7
    $shortcut.Save()
    Write-Host "已设置当前用户登录后自动启动，快捷方式位于 $shortcutPath"
    return
}

$previousDir = $env:SYNC_DATA_DIR
$previousPort = $env:SYNC_PORT
Push-Location -LiteralPath $projectDir
try {
    $index = Join-Path $projectDir 'dist\index.html'
    if (!(Test-Path -LiteralPath $index -PathType Leaf) -or
        !(Select-String -LiteralPath $index -SimpleMatch 'name="storage-api-base" content="/api/v1"' -Quiet -Encoding UTF8)) {
        Write-Host '正在构建使用 /api/v1 的同步版网页…'
        & pnpm.cmd run build:web
        if ($LASTEXITCODE -ne 0) { throw '同步网页构建失败，请检查 Node.js、pnpm 和项目依赖。' }
    }
    $env:SYNC_DATA_DIR = $dataPath
    $env:SYNC_PORT = [string]$Port
    & node.exe server/sync-server.mjs
    if ($LASTEXITCODE -ne 0) { throw '同步服务已退出，请检查上方错误信息。' }
} finally {
    $env:SYNC_DATA_DIR = $previousDir
    $env:SYNC_PORT = $previousPort
    Pop-Location
}
