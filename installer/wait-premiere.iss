{ Shared by the web installer, the embedded panel patch and the full installer. }
var
  WaitPage: TOutputProgressWizardPage;
  WaitCancelled: Boolean;
  ProcessService: Variant;
  UseFallback: Boolean;

procedure StopWaiting(Sender: TObject);
begin
  WaitCancelled := True;
end;

procedure InitPremiereWait;
var StopButton: TNewButton;
begin
  WaitPage := CreateOutputProgressPage('Ожидаю закрытия Premiere',
    'Сохраните проект и выйдите из Premiere. Установка продолжится автоматически.');
  StopButton := TNewButton.Create(WaitPage);
  StopButton.Parent := WaitPage.Surface;
  StopButton.SetBounds(0, ScaleY(95), ScaleX(170), ScaleY(26));
  StopButton.Caption := 'Отменить ожидание';
  StopButton.OnClick := @StopWaiting;
end;

{ 0 = closed, 1 = running, -1 = could not determine status. }
function PremiereState: Integer;
var Locator, Rows: Variant; Code: Integer;
begin
  Result := -1;
  if not UseFallback then begin
    try
      if VarIsEmpty(ProcessService) then begin
        Locator := CreateOleObject('WbemScripting.SWbemLocator');
        ProcessService := Locator.ConnectServer('.', 'root\CIMV2');
      end;
      Rows := ProcessService.ExecQuery('SELECT ProcessId FROM Win32_Process WHERE Name = ''Adobe Premiere Pro.exe''');
      if Rows.Count > 0 then Result := 1 else Result := 0;
      exit;
    except
      Log('WMI unavailable, checking Premiere using PowerShell: ' + GetExceptionMessage);
      UseFallback := True;
    end;
  end;
  if Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -Command "try { if (Get-Process -ErrorAction Stop | Where-Object { $_.ProcessName -eq ''Adobe Premiere Pro'' }) { exit 42 } else { exit 0 } } catch { exit 2 }"',
    '', SW_HIDE, ewWaitUntilTerminated, Code) then begin
    if Code = 0 then Result := 0;
    if Code = 42 then Result := 1;
  end;
end;

function WaitForPremiere: String;
var State, Elapsed, I: Integer;
begin
  Result := '';
  State := PremiereState;
  if State = 1 then begin
    Log('Waiting for Premiere to exit');
    WaitCancelled := False;
    Elapsed := 0;
    WaitPage.Show;
    try
      while State = 1 do begin
        if Elapsed < 30 then
          WaitPage.SetText('Premiere ещё работает. Не закрывайте установщик.',
            'Ожидание — ' + IntToStr(Elapsed) + ' с')
        else
          WaitPage.SetText('Проверьте в диспетчере задач, завершился ли Premiere.',
            'Процесс Adobe Premiere Pro.exe ещё запущен.');
        for I := 1 to 10 do begin
          WaitPage.SetProgress(0, 0);
          if WaitCancelled then begin
            Result := 'Ожидание отменено. Чтобы продолжить, нажмите «Повторить».';
            exit;
          end;
          Sleep(100);
        end;
        Elapsed := Elapsed + 1;
        if WizardSilent and (Elapsed >= 120) then begin
          Result := 'Premiere всё ещё запущен. Повторите установку после выхода.';
          exit;
        end;
        State := PremiereState;
      end;
    finally
      WaitPage.Hide;
    end;
    if State = 0 then Log('Premiere exited, resuming automatically');
  end;
  if State < 0 then
    Result := 'Windows не разрешила проверить процессы. Установка приостановлена. Нажмите «Повторить» после восстановления доступа.';
end;
