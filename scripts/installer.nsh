!ifndef BUILD_UNINSTALLER
  !macro _CINEBOX_CLEAN_LEGACY_CAPACITOR _DIR
    ${if} "${_DIR}" != ""
      ${if} ${FileExists} "${_DIR}\resources\app.asar.unpacked\node_modules\@capacitor\*.*"
        ; v1.3.0 / v1.3.1 曾将 Android Gradle 缓存打包进 app.asar.unpacked，路径超过 260 字符会导致旧卸载器 Rename 回滚并误报「无法关闭」
        ; 在调用旧卸载器之前用长路径前缀 \\?\ 预清理该无用目录，保证旧版原地平滑升级
        nsExec::Exec `"$SYSDIR\cmd.exe" /c rd /s /q "\\?\${_DIR}\resources\app.asar.unpacked\node_modules\@capacitor"`
        Pop $R7
      ${endIf}
    ${endIf}
  !macroend

  !macro customInit
    Push $R7
    Push $R8
    Push $R9

    !insertmacro _CINEBOX_CLEAN_LEGACY_CAPACITOR "$INSTDIR"

    ReadRegStr $R8 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R8 != ""
    ${andIf} $R8 != "$INSTDIR"
      !insertmacro _CINEBOX_CLEAN_LEGACY_CAPACITOR "$R8"
    ${endIf}

    ReadRegStr $R9 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R9 != ""
    ${andIf} $R9 != "$INSTDIR"
    ${andIf} $R9 != "$R8"
      !insertmacro _CINEBOX_CLEAN_LEGACY_CAPACITOR "$R9"
    ${endIf}

    Pop $R9
    Pop $R8
    Pop $R7
  !macroend
!endif
