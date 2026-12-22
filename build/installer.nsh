; Jarvis additions to the Windows installer. electron-builder includes this file (electron-builder.yml,
; nsis.include) and runs customUnInstall in the uninstaller, before the program files are removed.
;
; INS-03 (final QA, 22 Dec 2026): uninstall removes what the app put outside its own folder, so nothing
; is left that tries to start a program that is gone:
;   1. The reminder tasks of electron/services/os-reminders.js: Task Scheduler folder \Jarvis, tasks
;      named reminder-<id> (FOLDER and PREFIX there). Only tasks named reminder-* are deleted, the same
;      rule os-reminders.js keeps for itself; the folder goes only when nothing else is left in it.
;   2. The "start with Windows" value of electron/services/launch-at-login.js. Electron's
;      setLoginItemSettings writes it to HKCU\...\CurrentVersion\Run under the app's AppUserModelId
;      (electron/main.js APP_ID), with its on/off mark under Explorer\StartupApproved\Run.
; An update runs the old uninstaller with --updated (electron-builder installUtil.nsh). Then nothing
; here runs: the program path stays the same, so the reminders and the startup choice must survive.
; The customer's data is kept (electron-builder.yml deleteAppDataOnUninstall: false).
; Linux and macOS have no uninstall step that can reach the user's own folders; the manual cleanup
; is in README.md, "Uninstall".
; tests/node/installer-uninstall.test.js keeps these names equal to the ones in the code.

!define JARVIS_TASK_FOLDER "Jarvis"
!define JARVIS_TASK_PREFIX "reminder-"
!define JARVIS_RUN_VALUE "com.jarvis.desktop"

!macro customUnInstall
  Push $R0
  Push $R1
  Push $R2
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "--updated" $R1
  ${if} ${Errors}
    ClearErrors
    DetailPrint "Removing the ${PRODUCT_NAME} reminder tasks and the start-with-Windows entry"
    ; Task Scheduler's own COM interface (every Windows from 7 on; no ScheduledTasks module needed).
    ; A missing folder is not an error. Exit code is ignored: a task left behind is not worth failing
    ; the uninstall for.
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "try { $$s = New-Object -ComObject Schedule.Service; $$s.Connect(); $$f = $$s.GetFolder('\${JARVIS_TASK_FOLDER}') } catch { exit 0 }; $$names = @($$f.GetTasks(1) | ForEach-Object { $$_.Name } | Where-Object { $$_ -like '${JARVIS_TASK_PREFIX}*' }); foreach ($$n in $$names) { try { $$f.DeleteTask($$n, 0) } catch {} }; if (@($$f.GetTasks(1)).Count -eq 0 -and @($$f.GetFolders(0)).Count -eq 0) { try { $$s.GetFolder('\').DeleteFolder('${JARVIS_TASK_FOLDER}', 0) } catch {} }; exit 0"`
    Pop $R2
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${JARVIS_RUN_VALUE}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${JARVIS_RUN_VALUE}"
    ClearErrors
  ${endIf}
  Pop $R2
  Pop $R1
  Pop $R0
!macroend
