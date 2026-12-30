param([int]$Port = 8820)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot

$lanIps = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
        $_.IPAddress -notlike '127.*' -and
        $_.IPAddress -notlike '169.254.*' -and
        $_.InterfaceAlias -notmatch 'Loopback|vEthernet|WSL|Bluetooth'
    } | Select-Object -ExpandProperty IPAddress -Unique

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  词忆 · LexiMem 大学英语科学背单词 · 本地/局域网服务" -ForegroundColor White
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  本机电脑访问 : http://127.0.0.1:$Port/" -ForegroundColor Green
if ($lanIps) {
    foreach ($ip in $lanIps) {
        Write-Host "  手机/平板访问: http://${ip}:$Port/" -ForegroundColor Cyan
    }
}
Write-Host "  提示：按 Ctrl+C 可随时停止服务。" -ForegroundColor Gray
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

$listener = New-Object System.Net.HttpListener
try {
    $listener.Prefixes.Add("http://+:$Port/")
    $listener.Start()
} catch {
    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add("http://127.0.0.1:$Port/")
    $listener.Start()
    Write-Host "  [提示] 如需手机局域网访问，请以管理员身份运行或直接访问 GitHub Pages 在线版。" -ForegroundColor Yellow
}

$mime = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.csv'  = 'text/csv; charset=utf-8'
    '.txt'  = 'text/plain; charset=utf-8'
}

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $reqPath = [Uri]::UnescapeDataString($ctx.Request.Url.AbsolutePath)
        if ($reqPath -eq '/') { $reqPath = '/index.html' }
        $localPath = Join-Path $root ($reqPath.TrimStart('/') -replace '/', '\')
        if (Test-Path -LiteralPath $localPath -PathType Leaf) {
            $ext = [IO.Path]::GetExtension($localPath).ToLowerInvariant()
            $ctx.Response.ContentType = if ($mime.ContainsKey($ext)) { $mime[$ext] } else { 'application/octet-stream' }
            $ctx.Response.Headers['Cache-Control'] = 'no-cache'
            $bytes = [IO.File]::ReadAllBytes($localPath)
            $ctx.Response.ContentLength64 = $bytes.Length
            $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        } else {
            $ctx.Response.StatusCode = 404
            $msg = [Text.Encoding]::UTF8.GetBytes("404 Not Found: $reqPath")
            $ctx.Response.OutputStream.Write($msg, 0, $msg.Length)
        }
        $ctx.Response.OutputStream.Close()
    }
} finally {
    $listener.Stop()
}
