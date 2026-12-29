param(
  [Parameter(Mandatory = $true)][string]$PayloadPath
)

$ErrorActionPreference = 'Stop'

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null

  $payload = Get-Content -LiteralPath $PayloadPath -Raw -Encoding UTF8 | ConvertFrom-Json

  function Escape-Xml([string]$value) {
    return [System.Security.SecurityElement]::Escape($value)
  }

  $title = Escape-Xml ([string]$payload.title)
  $body = Escape-Xml ([string]$payload.body)
  $launch = Escape-Xml ([string]$payload.launch)
  # Keep this script ASCII-only: Windows PowerShell 5.1 reads BOM-less .ps1 files as ANSI.
  $closeLabel = [string]([char]0x5173) + [string]([char]0x95ED)

  $texts = "<text>$title</text>"
  if ([string]$payload.body -ne '') {
    $texts = $texts + "`n      <text>$body</text>"
  }

  $xml = @"
<toast launch="$launch" activationType="protocol" scenario="reminder">
  <visual>
    <binding template="ToastGeneric">
      $texts
    </binding>
  </visual>
  <actions>
    <action activationType="system" arguments="dismiss" content="$closeLabel"/>
  </actions>
</toast>
"@

  $document = New-Object Windows.Data.Xml.Dom.XmlDocument
  $document.LoadXml($xml)
  $toast = New-Object Windows.UI.Notifications.ToastNotification $document
  $toast.Tag = [string]$payload.tag
  $toast.Group = 'Notifications'

  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier([string]$payload.aumid)
  $notifier.Show($toast)
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
