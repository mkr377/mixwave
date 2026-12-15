Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
vbsPath = scriptDir & "\desktop\MixWave-Desktop.vbs"
shell.Run """" & vbsPath & """", 0, False
