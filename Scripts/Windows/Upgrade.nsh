; The first branded installer recognizes only our marked prior Windows build.
; Do not merge independent libraries or touch an unrecognized program folder.
!define OLDKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\SecondRise"
!ifdef REHEARSAL
  !define LOCALROOT "${REHEARSAL}"
  !define OLDENTRY "${REHEARSAL}\Second Rise.lnk"
!else
  !define LOCALROOT "$LOCALAPPDATA"
  !define OLDENTRY "$SMPROGRAMS\Second Rise.lnk"
!endif
!define OLDAPP "${LOCALROOT}\Programs\Second Rise"
!define OLDDATA "${LOCALROOT}\Second Rise\Data"
!define NEWDATA "${LOCALROOT}\Selecta\Data"
Var Upgrade
Var MovedData

!macro CheckDirectDirectory Folder
  System::Call 'kernel32::GetFileAttributesW(w "${Folder}") i.r0'
  StrCmp $0 -1 +4
  IntOp $0 $0 & 0x400
  IntCmp $0 0 +2
    Goto conflict
!macroend

!macro CheckLegacyProgram Program
  ${If} ${FileExists} "${OLDAPP}\${Program}"
    System::Call 'kernel32::CreateFileW(w "${OLDAPP}\${Program}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0'
    StrCmp $0 -1 held
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
!macroend

Function CheckUpgrade
  IfFileExists "${OLDAPP}\SecondRise.install" detected
  StrCmp $Upgrade "yes" conflict
  Return
  detected:
    !insertmacro CheckDirectDirectory "${OLDAPP}"
    !insertmacro CheckDirectDirectory "${LOCALROOT}\Second Rise"
    !insertmacro CheckDirectDirectory "${OLDDATA}"
    !insertmacro CheckDirectDirectory "${LOCALROOT}\Selecta"
    IfFileExists "$Backup" conflict
    IfFileExists "${OLDAPP}\Data" conflict
    IfFileExists "${OLDAPP}\Previous.lnk" conflict
    IfFileExists "${OLDAPP}\Uninstall.exe" +2
      Goto conflict
    IfFileExists "${OLDENTRY}" +2
      Goto conflict
    IfFileExists "${OLDDATA}" 0 +2
      IfFileExists "${NEWDATA}" conflict
    ClearErrors
    ${GetFileVersion} "${OLDAPP}\SecondRise.exe" $0
    IfErrors conflict
    StrCpy $3 $0 -2
    StrCmp "$3.0" $0 +2
      Goto conflict
    FileOpen $1 "${OLDAPP}\SecondRise.install" r
    IfErrors conflict
    FileRead $1 $2
    FileClose $1
    StrCmp $2 "Second Rise $3$\r$\n" +2
      Goto conflict
    !ifndef REHEARSAL
      ReadRegStr $0 HKCU "${OLDKEY}" "InstallLocation"
      StrCmp $0 "${OLDAPP}" +2
        Goto conflict
      ReadRegStr $0 HKCU "${OLDKEY}" "DisplayVersion"
      StrCmp $0 "$3" +2
        Goto conflict
    !endif
    ${VersionCompare} "${RELEASE}" "$3" $0
    StrCmp $0 1 +2
      Goto conflict
    !insertmacro CheckLegacyProgram "SecondRise.exe"
    !insertmacro CheckLegacyProgram "RiseTool.exe"
    !insertmacro CheckLegacyProgram "RiseClock.exe"
    !insertmacro CheckLegacyProgram "StemEngine\RiseParts.exe"
    !insertmacro CheckLegacyProgram "LibraryReader.exe"
    StrCpy $Upgrade "yes"
    Return
  held:
    Call DiscardStaged
    MessageBox MB_ICONSTOP|MB_OK "Close the previous player and its tools before updating." /SD IDOK
    SetErrorLevel 5
    Abort
  conflict:
    Call DiscardStaged
    MessageBox MB_ICONSTOP|MB_OK "Setup found a conflicting installation or library. Both copies have been left alone." /SD IDOK
    SetErrorLevel 3
    Abort
FunctionEnd

; Each move is within this user's local profile. Neither library is ever
; deleted or overwritten. Recover in reverse order on an activation failure.
Function PreserveUpgrade
  StrCmp $Upgrade "yes" 0 done
  Call CheckUpgrade
  !insertmacro MoveProgram "${OLDAPP}" "$Backup" savePrevious busy
  !insertmacro MoveProgram "${OLDENTRY}" "$Backup\Previous.lnk" saveLink restoreProgram
  IfFileExists "${OLDDATA}" 0 done
  ClearErrors
  CreateDirectory "${LOCALROOT}\Selecta"
  IfErrors restoreLink
  !insertmacro MoveProgram "${OLDDATA}" "${NEWDATA}" saveData restoreLink
  StrCpy $MovedData "yes"
  done:
    Return
  restoreLink:
    !insertmacro MoveProgram "$Backup\Previous.lnk" "${OLDENTRY}" recoverLink failed
  restoreProgram:
    !insertmacro MoveProgram "$Backup" "${OLDAPP}" recoverProgram failed
  busy:
    Call DiscardStaged
    SetErrorLevel 6
    Abort "Windows is using the previous installation. Close the player and try again."
  failed:
    Call DiscardStaged
    SetErrorLevel 7
    Abort "Windows could not restore the previous installation. It is saved in $Backup."
FunctionEnd

Function UndoUpgrade
  StrCmp $Upgrade "yes" 0 done
  StrCmp $MovedData "yes" 0 link
  !insertmacro MoveProgram "${NEWDATA}" "${OLDDATA}" undoData failed
  link:
    !insertmacro MoveProgram "$Backup\Previous.lnk" "${OLDENTRY}" undoLink failed
    !insertmacro MoveProgram "$Backup" "${OLDAPP}" undoProgram failed
  done:
    Return
  failed:
    Call DiscardStaged
    SetErrorLevel 7
    Abort "Windows could not finish restoring the previous version. Your files have been kept."
FunctionEnd
