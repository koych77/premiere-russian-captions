#define Engine "{localappdata}\Programs\RussianSubtitles"
[Setup]
AppName=Русские субтитры для Premiere
AppVersion=4.0.1
AppPublisher=koych77
AppPublisherURL=https://github.com/koych77/premiere-russian-captions
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
CreateAppDir=no
Uninstallable=no
CreateUninstallRegKey=no
CloseApplications=no
RestartApplications=no
WizardStyle=modern
SetupLogging=yes
SetupMutex=RussianCaptionsWeb400
OutputBaseFilename=RussianCaptions-Setup

[Languages]
Name: "russian"; MessagesFile: "compiler:Languages\Russian.isl"

[Files]
Source: "..\dist\web\PanelUpdate.exe"; Flags: dontcopy

[Code]
const
  BaseUrl = 'https://github.com/koych77/premiere-russian-captions/releases/download/v3.4.2/RussianCaptions-Setup.exe';
  BaseHash = '47015f7d498fa10fdc3777f3c4f64d5b325b8889d1b3510f9a4f802050160292';
var
  Page: TDownloadWizardPage;
  Complete, PatchExtracted: Boolean;

function RuntimeAvailable: Boolean;
var Root, Lib: String;
begin
  Root := ExpandConstant('{#Engine}\');
  Lib := Root + 'runtime\Lib\site-packages\';
  Result := FileExists(Root + 'runtime\python.exe') and
    FileExists(Lib + 'sherpa_onnx\lib\_sherpa_onnx.cp311-win_amd64.pyd') and
    FileExists(Lib + 'faster_whisper-1.2.1.dist-info\METADATA') and
    FileExists(Lib + 'av-18.1.1.dist-info\METADATA') and
    FileExists(Lib + 'ctranslate2-4.9.0.dist-info\METADATA') and
    FileExists(Root + 'models\speakers\embedding.onnx') and
    FileExists(Root + 'models\speakers\segmentation.onnx');
end;

function DownloadProgress(const Url, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  Result := not Page.AbortedByUser;
end;

#include "..\installer\wait-premiere.iss"

procedure InitializeWizard;
begin
  InitPremiereWait;
  Page := CreateDownloadPage('Компоненты распознавания речи',
    'Первая установка требует подключения к интернету. Дождитесь завершения загрузки.', @DownloadProgress);
  WizardForm.FinishedLabel.Caption := 'Установлена версия 4.0.1. Откройте «Окно → Расширения → Русские субтитры» в Premiere.';
end;

function InstallPart(const FileName: String): Boolean;
var Code: Integer;
begin
  Result := Exec(ExpandConstant('{tmp}\') + FileName,
    '/VERYSILENT /SUPPRESSMSGBOXES /SP- /NORESTART /NOCLOSEAPPLICATIONS',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
  Log(Format('%s exit code %d', [FileName, Code]));
  Result := Result and (Code = 0);
end;

procedure VerifyPanelFile(const Name, Expected: String);
var Installed: String;
begin
  Installed := ExpandConstant('{userappdata}\Adobe\CEP\extensions\local.russian.captions\') + Name;
  if not FileExists(Installed) then RaiseException('Панель не установлена. Нет файла ' + Installed);
  if CompareText(GetSHA256OfFile(Installed), Expected) <> 0 then
    RaiseException('Не удалось обновить файл ' + Installed + '. Проверьте доступ к папке расширений.');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if Complete then exit;
  Result := WaitForPremiere;
  if Result <> '' then exit;
  Page.Clear;
  Page.Show;
  try
    try
      if not PatchExtracted then begin
        ExtractTemporaryFile('PanelUpdate.exe');
        PatchExtracted := True;
      end;
      if not RuntimeAvailable then begin
        Page.Add(BaseUrl, 'RuntimeSetup.exe', BaseHash);
        Page.Download;
        Page.SetText('Установка компонентов и модели речи. При первой установке загружается до 1,6 ГБ.', '');
        if not InstallPart('RuntimeSetup.exe') or not RuntimeAvailable then begin
          Result := 'Не удалось установить движок. Проверьте доступ к GitHub и Hugging Face и свободное место.';
          exit;
        end;
      end;
      Page.SetText('Установка панели 4.0.1 и проверка модели распознавания…', '');
      Page.SetProgress(0, 0);
      if not InstallPart('PanelUpdate.exe') then begin
        Result := 'Не удалось установить панель. Проверьте свободное место и доступ к модели на Hugging Face.';
        exit;
      end;
      #include "..\build\verify-panel.iss"
      Log('Verified Russian Captions 4.0.1');
      Complete := True;
    except
      Result := GetExceptionMessage;
    end;
  finally
    Page.Hide;
  end;
end;
