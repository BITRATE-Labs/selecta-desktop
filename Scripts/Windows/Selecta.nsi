Unicode True
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID zlib
SetDatablockOptimize on
CRCCheck force
Name "Selecta"
Caption "Selecta ${RELEASE} Setup"
OutFile "${ARTIFACT}"
VIProductVersion "${RELEASE}.0"
VIAddVersionKey /LANG=1033 "ProductName" "Selecta"
VIAddVersionKey /LANG=1033 "FileDescription" "Selecta per-user installer"
VIAddVersionKey /LANG=1033 "FileVersion" "${RELEASE}.0"
VIAddVersionKey /LANG=1033 "ProductVersion" "${RELEASE}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Selecta contributors"
; A rehearsal registers itself only under a key of its own, passed as REGKEY.
!ifdef REHEARSAL
  !define PROGRAMS "${REHEARSAL}\Programs"
  !define STARTENTRY "${REHEARSAL}\Selecta.lnk"
  !define DESKTOPENTRY "${REHEARSAL}\Desktop-Selecta.lnk"
  !define PROFILE "${REHEARSAL}\Selecta\Data"
!else
  !define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Selecta"
  !define PROGRAMS "$LOCALAPPDATA\Programs"
  !define STARTENTRY "$SMPROGRAMS\Selecta.lnk"
  !define DESKTOPENTRY "$DESKTOP\Selecta.lnk"
  !define PROFILE "$LOCALAPPDATA\Selecta\Data"
!endif
InstallDir "${PROGRAMS}\Selecta"
!include "MUI2.nsh"
!include "WordFunc.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "Win\COM.nsh"
Var Previous
Var Pending
Var Staged
Var Backup
!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_WELCOMEPAGE_TITLE "Install Selecta"
!define MUI_WELCOMEPAGE_TEXT "Install Selecta ${RELEASE} for this Windows account.$\r$\n$\r$\nClose Selecta first. Setup keeps your library, mappings and recordings in their own folder.$\r$\n$\r$\nThe app can read your local Rekordbox collection. Your original files stay untouched."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "You can open Selecta from the Start menu. Add music folders from the Library menu."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Selecta.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Selecta"
; Use the second optional action on the standard finish page.
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "Create a desktop shortcut"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION CreateDesktopShortcut
!define MUI_PAGE_CUSTOMFUNCTION_SHOW FinishOptions
!insertmacro MUI_PAGE_FINISH
!define MUI_UNWELCOMEPAGE_TEXT "This removes Selecta from your Start menu and the program folder. Your local library, mappings and recordings will be kept."
!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"

Function FinishOptions
  IfFileExists "${DESKTOPENTRY}" 0 +2
    ShowWindow $mui.FinishPage.ShowReadme ${SW_HIDE}
FunctionEnd

Function CreateDesktopShortcut
  ; Never replace an existing link, even if it appeared after showing the page.
  System::Call 'kernel32::CopyFileW(w "${STARTENTRY}", w "${DESKTOPENTRY}", i 1) i.r0'
  StrCmp $0 0 0 +2
    MessageBox MB_ICONEXCLAMATION|MB_OK "Windows couldn't create the desktop shortcut. You can open Selecta from the Start menu."
FunctionEnd

Function un.RemoveDesktopShortcut
  IfFileExists "${DESKTOPENTRY}" 0 done
  ; Leave unrelated or retargeted shortcuts alone.
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${DESKTOPENTRY}",0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
        ${If} $2 = 0
        ${AndIf} $3 == "$INSTDIR\Selecta.exe"
          Delete "${DESKTOPENTRY}"
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
  done:
FunctionEnd

Function .onInit
  SetShellVarContext current
  ; Ignore /D so a copied marker can never select an unrelated program folder.
  StrCpy $INSTDIR "${PROGRAMS}\Selecta"
  System::Call 'kernel32::GetCurrentProcessId() i.r0'
  StrCpy $Pending "$INSTDIR.next-${RELEASE}-$0"
  StrCpy $Backup "$INSTDIR.before-${RELEASE}"
  IfFileExists "$Backup" 0 +2
    StrCpy $Backup "$Backup-$0"
  StrCpy $Previous ""
  IfFileExists "$Pending" occupied
  IfFileExists "$INSTDIR" 0 vacant
    Call CheckRemains
    StrCmp $Previous "remains" 0 existing
  vacant:
  IfFileExists "${STARTENTRY}" occupied
  !ifdef REGKEY
    ReadRegStr $0 HKCU "${REGKEY}" "UninstallString"
    StrCmp $0 "" +2
      Goto occupied
  !endif
  StrCmp $Previous "" 0 +2
    Call CheckUpgrade
  Return
  existing:
    IfFileExists "$INSTDIR\Data" occupied
    IfFileExists "$INSTDIR\Selecta.install" +2
      Goto occupied
    IfFileExists "$INSTDIR\Uninstall.exe" +2
      Goto occupied
    IfFileExists "${STARTENTRY}" +2
      Goto occupied
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
    IntOp $0 $0 & 0x400
    IntCmp $0 0 +2
      Goto occupied
    ClearErrors
    ${GetFileVersion} "$INSTDIR\Selecta.exe" $0
    IfErrors occupied
    StrCpy $Previous $0 -2
    StrCmp "$Previous.0" $0 +2
      Goto occupied
    FileOpen $1 "$INSTDIR\Selecta.install" r
    IfErrors occupied
    FileRead $1 $2
    FileClose $1
    StrCmp $2 "Selecta $Previous$\r$\n" +2
      Goto occupied
    !ifdef REGKEY
      ReadRegStr $0 HKCU "${REGKEY}" "InstallLocation"
      StrCmp $0 "$INSTDIR" +2
        Goto occupied
      ; Selecta writes its own version here after it updates itself.
      ReadRegStr $1 HKCU "${REGKEY}" "DisplayVersion"
      ${VersionCompare} "$1" "${RELEASE}" $0
      StrCmp $0 1 0 +2
        StrCpy $Previous $1
    !endif
    ${VersionCompare} "${RELEASE}" "$Previous" $0
    StrCmp $0 1 +4
      MessageBox MB_ICONINFORMATION|MB_OK "You already have this version of Selecta or a newer one." /SD IDOK
      SetErrorLevel 3
      Abort
    Call CheckClosed
    Return
  occupied:
    MessageBox MB_ICONSTOP|MB_OK "The program folder or shortcut is already in use. Setup has left your installation alone." /SD IDOK
    SetErrorLevel 3
    Abort
FunctionEnd

; Uninstallers up to 0.8.8 left the versions Selecta had updated itself to.
; Move those away like a previous program. Anything else needs a look.
Function CheckRemains
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR") i.r0'
  IntOp $0 $0 & 0x410
  IntCmp $0 0x10 +2
    Return
  StrCpy $Previous "remains"
  FindFirst $1 $2 "$INSTDIR\*.*"
  ${DoWhile} $2 != ""
    ${If} $2 != "."
    ${AndIf} $2 != ".."
    ${AndIf} $2 != "Versions"
    ${AndIf} $2 != "Selecta.install"
      StrCpy $Previous ""
    ${EndIf}
    FindNext $1 $2
  ${Loop}
  FindClose $1
FunctionEnd

!define TRAYHELP "If Selecta is in the tray, right-click its icon and choose Quit Selecta."
; Probe an existing file for exclusive access without writing to it.
!macro CheckFree PATH
  ${If} ${FileExists} "${PATH}"
    System::Call 'kernel32::CreateFileW(w "${PATH}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) p.r0'
    StrCmp $0 -1 locked
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
!macroend
Function CheckClosed
  ; An updated Selecta runs from Versions, not from the program checked
  ; below. The window and the tray icon both keep this file open.
  !insertmacro CheckFree "${PROFILE}\window.lock"
  !insertmacro CheckFree "$INSTDIR\Selecta.exe"
  !insertmacro CheckFree "$INSTDIR\SelectaClock.exe"
  !insertmacro CheckFree "$INSTDIR\SelectaTool.exe"
  !insertmacro CheckFree "$INSTDIR\LibraryReader.exe"
  !insertmacro CheckFree "$INSTDIR\StemEngine\SelectaParts.exe"
  Return
  locked:
    Call DiscardStaged
    MessageBox MB_ICONSTOP|MB_OK "Close Selecta and its tools before updating. ${TRAYHELP} Setup will leave them running." /SD IDOK
    SetErrorLevel 5
    Abort
FunctionEnd

; Folder switches are on the same volume. Another Windows process can
; briefly hold a child file after extraction. Never replace a destination.
!macro MoveProgram From To Name Failure
  StrCpy $R8 40
  ${Name}_attempt:
    ClearErrors
    Rename "${From}" "${To}"
    IfErrors 0 ${Name}_done
    IfFileExists "${To}" ${Failure}
    IfFileExists "${From}" 0 ${Failure}
    IntOp $R8 $R8 - 1
    StrCmp $R8 0 ${Failure}
    Sleep 125
    Goto ${Name}_attempt
  ${Name}_done:
!macroend

; Only remove known files from the staging directory this process made.
!include "Upgrade.nsh"
!include "Cleanup.nsh"
; An old interrupted extraction or a user's extra file must survive.
Function DiscardStaged
  StrCmp $Staged "yes" 0 done
  StrCpy $Staged ""
  SetOutPath "$TEMP"
  !macro CheckStagingFolder Path
    System::Call 'kernel32::GetFileAttributesW(w "${Path}") i.r0'
    StrCmp $0 -1 +4
    IntOp $0 $0 & 0x400
    IntCmp $0 0 +2
      Goto done
  !macroend
  !insertmacro CheckStagingFolder "$Pending"
  !insertmacro CheckStagingFolder "$Pending\Crate"
  !insertmacro CheckStagingFolder "$Pending\Example"
  !insertmacro CheckStagingFolder "$Pending\docs"
  !insertmacro CheckStagingFolder "$Pending\Notices"
  !insertmacro CheckStagingFolder "$Pending\OpenVR"
  !insertmacro CheckStagingFolder "$Pending\StemEngine"
  Push $INSTDIR
  StrCpy $INSTDIR "$Pending"
  Delete "$INSTDIR\Selecta.exe"
  !include "${REMOVE_FILES}"
  Delete "$INSTDIR\Selecta.install"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Pop $INSTDIR
  done:
FunctionEnd

Function .onInstFailed
  Call DiscardStaged
FunctionEnd

Section "Selecta"
  SetShellVarContext current
  StrCmp $Previous "" +2
    Call CheckClosed
  IfFileExists "$Pending" fail
  ${GetParent} "$Pending" $0
  CreateDirectory "$0"
  System::Call 'kernel32::CreateDirectoryW(w "$Pending", p 0) i.r0'
  StrCmp $0 1 +2
    Goto fail
  StrCpy $Staged "yes"
  ClearErrors
  SetOverwrite off
  !include "${INSTALL_FILES}"
  SetOutPath "$Pending"
  FileOpen $0 "$Pending\Selecta.install" w
  IfErrors fail
  FileWrite $0 "Selecta ${RELEASE}$\r$\n"
  FileClose $0
  WriteUninstaller "$Pending\Uninstall.exe"
  SetOutPath "$TEMP"
  IfErrors fail
  StrCmp $Previous "" publish
    Call CheckClosed
    ${If} $Previous == "remains"
      FileOpen $0 "$INSTDIR\Selecta.install" w
      FileWrite $0 "Selecta $\r$\n"
      FileClose $0
    ${EndIf}
    !insertmacro MoveProgram "$INSTDIR" "$Backup" preserve busy
  publish:
    Call PreserveUpgrade
    !insertmacro MoveProgram "$Pending" "$INSTDIR" activate restore
    StrCpy $Staged ""
    Goto register
  restore:
    Call UndoUpgrade
    StrCmp $Previous "" busy
    !insertmacro MoveProgram "$Backup" "$INSTDIR" rollback restoreFailed
  busy:
    Call DiscardStaged
    SetErrorLevel 6
    Abort "Windows is still using the program folder. Close Selecta and any open files, then run Setup again."
  restoreFailed:
    Call DiscardStaged
    SetErrorLevel 7
    Abort "Windows could not restore the previous program. It is saved in $Backup."
  register:
  SetOutPath "$INSTDIR"
  IfFileExists "${STARTENTRY}" +2
    CreateShortcut "${STARTENTRY}" "$INSTDIR\Selecta.exe" "" "$INSTDIR\Selecta.exe" 0 SW_SHOWNORMAL "" "Selecta"
  !ifndef REHEARSAL
    WriteRegStr HKCU "Software\Classes\selecta" "" "URL:Selecta room"
    WriteRegStr HKCU "Software\Classes\selecta" "URL Protocol" ""
    WriteRegStr HKCU "Software\Classes\selecta\shell\open\command" "" '"$INSTDIR\Selecta.exe" --invite "%1"'
  !endif
  !ifdef REGKEY
    WriteRegStr HKCU "${REGKEY}" "DisplayName" "Selecta"
    WriteRegStr HKCU "${REGKEY}" "DisplayVersion" "${RELEASE}"
    WriteRegStr HKCU "${REGKEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${REGKEY}" "DisplayIcon" '"$INSTDIR\Selecta.exe",0'
    WriteRegStr HKCU "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${REGKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${REGKEY}" "EstimatedSize" ${SIZE_KIB}
    WriteRegDWORD HKCU "${REGKEY}" "NoModify" 1
    WriteRegDWORD HKCU "${REGKEY}" "NoRepair" 1
  !endif
  IfErrors fail
  !ifndef REHEARSAL
    StrCmp $Upgrade "yes" 0 +2
      DeleteRegKey HKCU "${OLDKEY}"
  !endif
  ; The new version is in place. An older one is only in the way now.
  Call RemoveLeftovers
  Goto done
  fail:
    Call DiscardStaged
    SetErrorLevel 4
    Abort "Windows could not finish installing Selecta."
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  IfFileExists "$INSTDIR\Selecta.install" +2
    Abort "Installation marker missing."
  !ifdef REGKEY
    ReadRegStr $0 HKCU "${REGKEY}" "InstallLocation"
    StrCmp $INSTDIR $0 +2
      Abort "Open the uninstaller from Windows Settings."
  !endif
  !insertmacro CheckFree "${PROFILE}\window.lock"
  ClearErrors
  Delete "$INSTDIR\Selecta.exe"
  IfErrors 0 +2
  locked:
    Abort "Close Selecta before uninstalling. ${TRAYHELP}"
  !include "${REMOVE_FILES}"
  StrCpy $R0 "${PROGRAMS}\Selecta\Versions"
  StrCpy $R1 "${PROGRAMS}\Selecta\Selecta.install"
  Call un.RemoveFolder
  Call un.RemoveLeftovers
  Delete "${STARTENTRY}"
  Call un.RemoveDesktopShortcut
  !ifndef REHEARSAL
    ReadRegStr $0 HKCU "Software\Classes\selecta\shell\open\command" ""
    StrCmp $0 '"$INSTDIR\Selecta.exe" --invite "%1"' 0 +2
      DeleteRegKey HKCU "Software\Classes\selecta"
    ; Start with Windows, only when it starts this installation.
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Selecta"
    StrCpy $1 '"$INSTDIR\'
    StrLen $2 $1
    StrCpy $0 $0 $2
    StrCmp $0 $1 0 +2
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Selecta"
  !endif
  !ifdef REGKEY
    DeleteRegKey HKCU "${REGKEY}"
  !endif
  Delete "$INSTDIR\Selecta.install"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
