param(
  [Parameter(Mandatory = $true)][string]$Uri
)

$ErrorActionPreference = 'Stop'

try {
  $parsed = [System.Uri]$Uri
  $session = ''
  foreach ($pair in $parsed.Query.TrimStart('?').Split('&')) {
    if ($pair -eq '') { continue }
    $kv = $pair.Split('=', 2)
    if ($kv.Length -eq 2 -and $kv[0] -eq 'session') {
      $session = [System.Uri]::UnescapeDataString($kv[1])
      break
    }
  }

  # Session ids are internal identifiers; reject anything that could not be one.
  if ($session -notmatch '^[A-Za-z0-9._:-]{1,128}$') {
    $session = ''
  }

  $pending = Join-Path (Join-Path $env:USERPROFILE '.dsh') 'session-notify-pending.json'
  if ($session -eq '') {
    if (Test-Path -LiteralPath $pending) {
      Remove-Item -LiteralPath $pending -Force -ErrorAction SilentlyContinue
    }
  } else {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $payload = '{"sessionId":"' + $session + '","at":' + $now + '}'
    [System.IO.File]::WriteAllText($pending, $payload, (New-Object System.Text.UTF8Encoding($false)))
  }

  Start-Process -FilePath 'explorer.exe' -ArgumentList 'dsh://open'
} catch {
  exit 1
}
