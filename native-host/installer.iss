; Inno Setup script for Media Archiver (DLV) Native Host
; Builds a per-user Windows installer (no admin privileges required).

[Setup]
AppName=Media Archiver Native Host
AppVersion=1.0.5
AppPublisher=Media Archiver
DefaultDirName={localappdata}\dlv_host
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=dist
OutputBaseFilename=MediaArchiver-Host-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
UninstallDisplayName=Media Archiver Native Host

[Files]
Source: "dist\dlv_host.exe"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
Root: HKCU; Subkey: "Software\Mozilla\NativeMessagingHosts\dlv_host"; ValueType: string; ValueName: ""; ValueData: "{app}\dlv_host.json"; Flags: uninsdeletekey

[UninstallDelete]
Type: files; Name: "{app}\dlv_host.json"

[Code]
procedure CurStepChanged(CurStep: TSetupStep);
var
  ExePath: String;
  JsonPath: String;
  JsonContent: String;
begin
  if CurStep = ssPostInstall then
  begin
    ExePath := ExpandConstant('{app}\dlv_host.exe');
    StringChangeEx(ExePath, '\', '\\', True);
    JsonPath := ExpandConstant('{app}\dlv_host.json');
    JsonContent :=
      '{' + #13#10 +
      '  "name": "dlv_host",' + #13#10 +
      '  "description": "Media Archiver (DLV) Firefox extension native messaging host for yt-dlp",' + #13#10 +
      '  "path": "' + ExePath + '",' + #13#10 +
      '  "type": "stdio",' + #13#10 +
      '  "allowed_extensions": [' + #13#10 +
      '    "media-archiver@vrum.github.io"' + #13#10 +
      '  ]' + #13#10 +
      '}' + #13#10;
    SaveStringToFile(JsonPath, JsonContent, False);
  end;
end;
