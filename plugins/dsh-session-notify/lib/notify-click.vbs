Option Explicit

' Windowless click handler for the dsh-session-notify:// protocol.
' Registered as: wscript.exe //B //NoLogo "notify-click.vbs" "%1"
' wscript.exe is a GUI-subsystem program, so clicking a toast never opens a
' console/terminal window. The script writes the pending session and asks
' DSH's own dsh:// protocol to restore and focus the app window.

Dim uri, session
If WScript.Arguments.Count = 0 Then WScript.Quit 1
uri = WScript.Arguments(0)

Function IsHex(ByVal s)
  Dim re
  Set re = New RegExp
  re.Pattern = "^[0-9A-Fa-f]{2}$"
  IsHex = re.Test(s)
End Function

Function UrlDecode(ByVal s)
  Dim i, ch, hexPart, code
  UrlDecode = ""
  i = 1
  Do While i <= Len(s)
    ch = Mid(s, i, 1)
    If ch = "%" And i + 2 <= Len(s) Then
      hexPart = Mid(s, i + 1, 2)
      If IsHex(hexPart) Then
        code = CLng("&H" & hexPart)
        UrlDecode = UrlDecode & Chr(code)
        i = i + 3
      Else
        UrlDecode = UrlDecode & ch
        i = i + 1
      End If
    Else
      UrlDecode = UrlDecode & ch
      i = i + 1
    End If
  Loop
End Function

Function SessionFromUri(ByVal u)
  Dim q, pos, parts, i, pair, kv
  SessionFromUri = ""
  pos = InStr(u, "?")
  If pos = 0 Then Exit Function
  q = Mid(u, pos + 1)
  parts = Split(q, "&")
  For i = 0 To UBound(parts)
    pair = parts(i)
    If pair <> "" Then
      kv = Split(pair, "=", 2)
      If UBound(kv) = 1 Then
        If kv(0) = "session" Then
          SessionFromUri = UrlDecode(kv(1))
          Exit Function
        End If
      End If
    End If
  Next
End Function

session = SessionFromUri(uri)
Dim valid
Set valid = New RegExp
valid.Pattern = "^[A-Za-z0-9._:-]{1,128}$"
If Not valid.Test(session) Then session = ""

Dim shell, fso, pending, dir
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
pending = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.dsh\session-notify-pending.json"
dir = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\.dsh"

If session = "" Then
  On Error Resume Next
  If fso.FileExists(pending) Then fso.DeleteFile pending, True
  On Error GoTo 0
Else
  If Not fso.FolderExists(dir) Then fso.CreateFolder dir
  Dim bias, nowUtc, sec, ms, payload, f
  On Error Resume Next
  bias = CLng(shell.RegRead("HKLM\SYSTEM\CurrentControlSet\Control\TimeZoneInformation\ActiveTimeBias"))
  If Err.Number <> 0 Then
    Err.Clear
    bias = 0
  End If
  On Error GoTo 0
  nowUtc = DateAdd("n", bias, Now)
  sec = DateDiff("s", DateSerial(1970, 1, 1), nowUtc)
  ms = CDbl(sec) * 1000
  payload = "{""sessionId"":""" & session & """,""at"":" & CStr(ms) & "}"
  Set f = fso.CreateTextFile(pending, True, False)
  f.Write payload
  f.Close
End If

' Test seam: lets the unit test verify the file handoff without activating the app.
If shell.ExpandEnvironmentStrings("%DSH_SESSION_NOTIFY_TEST_NO_OPEN%") = "%DSH_SESSION_NOTIFY_TEST_NO_OPEN%" Then
  On Error Resume Next
  shell.Run "explorer.exe dsh://open", 0, False
End If
WScript.Quit 0
