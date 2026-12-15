Option Explicit
Dim fs, shell, scriptDir, ownerRoot, startScript, powershell, command
If WScript.Arguments.Count <> 1 Then WScript.Quit 2
Select Case LCase(WScript.Arguments(0))
  Case "saman-shared-store://start", "saman-shared-store://start/"
  Case Else
    WScript.Quit 2
End Select
Set fs = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fs.GetParentFolderName(WScript.ScriptFullName)
ownerRoot = fs.GetParentFolderName(fs.GetParentFolderName(scriptDir))
startScript = fs.BuildPath(scriptDir, "start-shared-owner.ps1")
If Not fs.FileExists(startScript) Then WScript.Quit 3
If Not fs.FileExists(fs.BuildPath(ownerRoot, "data\participation.sqlite")) Then WScript.Quit 3
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
' The URI is validated above and is never included in the shell command.
command = """" & powershell & """ -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & startScript & """ -OwnerRoot """ & ownerRoot & """"
shell.Run command, 0, False
