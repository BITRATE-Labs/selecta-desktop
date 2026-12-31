; Remove program folders that nothing opens any more. Every deletion of a
; whole folder, by setup and by the uninstaller, goes through RemoveFolder.
; The app follows the same rules in updates/cleanup.rs.
Var Unsafe

!macro RemoveBeside un Kind
  FindFirst $3 $4 "${PROGRAMS}\Selecta.${Kind}-*"
  ${DoWhile} $4 != ""
    StrCpy $R0 "${PROGRAMS}\$4"
    StrCpy $R1 "$R0\Selecta.install"
    Call ${un}RemoveFolder
    FindNext $3 $4
  ${Loop}
  FindClose $3
!macroend

!macro Cleanup un
; $R0 is a file or folder. Sets $Unsafe for a link, and for anything named
; Data, however deep. A missing path counts as a link.
Function ${un}CheckTree
  Push $R1
  Push $R2
  System::Call 'kernel32::GetFileAttributesW(w "$R0") i.R2'
  IntOp $R2 $R2 & 0x400
  ${If} $R2 <> 0
    StrCpy $Unsafe "yes"
  ${ElseIf} ${FileExists} "$R0\*.*"
    FindFirst $R1 $R2 "$R0\*.*"
    ${DoWhile} $R2 != ""
      ${If} $R2 == "Data"
        StrCpy $Unsafe "yes"
      ${ElseIf} $R2 != "."
      ${AndIf} $R2 != ".."
        Push $R0
        StrCpy $R0 "$R0\$R2"
        Call ${un}CheckTree
        Pop $R0
      ${EndIf}
      FindNext $R1 $R2
    ${Loop}
    FindClose $R1
  ${EndIf}
  Pop $R2
  Pop $R1
FunctionEnd

; $R0 is a folder whose path setup made itself. $R1 is the marker that makes
; it ours. Files Windows still holds stay for the next time, with the marker.
Function ${un}RemoveFolder
  ClearErrors
  FileOpen $1 "$R1" r
  ${IfNot} ${Errors}
    FileRead $1 $2 8
    StrCpy $Unsafe ""
    Call ${un}CheckTree
    ${If} $2 == "Selecta "
    ${AndIf} $Unsafe == ""
      SetOutPath "$TEMP"
      RMDir /r "$R0" ; Leaves the marker, which is open.
      FileClose $1
      RMDir /r "$R0"
      ${If} ${FileExists} "$R0"
      ${AndIfNot} ${FileExists} "$R1"
        FileOpen $1 "$R1" w
        FileWrite $1 "Selecta $\r$\n"
        FileClose $1
      ${EndIf}
    ${Else}
      FileClose $1
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

; Earlier program folders beside the installation.
Function ${un}RemoveLeftovers
  !insertmacro RemoveBeside "${un}" before
  !insertmacro RemoveBeside "${un}" next
  ClearErrors
FunctionEnd
!macroend
!insertmacro Cleanup ""
!insertmacro Cleanup "un."
