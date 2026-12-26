; ============================================================================
;  Chaos X Code — 自定义中文深色玻璃风安装向导（NSIS 3.x / Unicode）
;
;  设计要点：
;   · 深色品牌配色 #0B0F17 / #E5E7EB（欢迎页、完成页与每个内页的头部条）
;   · 品牌侧栏图 installer-sidebar.bmp（164x314）与头部图 installer-header.bmp（150x57）
;   · 按当前用户安装到 %LOCALAPPDATA%\Programs\ChaosXCode，无需管理员权限
;   · 安装时创建 %USERPROFILE%\.chaos 骨架目录（应用首次启动再写入 JSON 配置）
;   · 完成页提供“启动 Chaos X Code”与“打开 .chaos 配置目录”两个选项
;   · 支持静默安装 /S 与静默卸载 /S（静默卸载默认保留 .chaos）
;   · 卸载时交互询问是否一并删除 %USERPROFILE%\.chaos，默认保留
;
;  构建：node scripts/build-installer.mjs（自动传入下列 /D 参数）
; ============================================================================

Unicode true
ManifestDPIAware true
RequestExecutionLevel user

; ---------- 可由构建脚本通过 /D 覆盖的路径与版本 ----------
!ifndef APP_VERSION
  !define APP_VERSION "0.1.11"
!endif
!ifndef ROOT
  !define ROOT "${__FILEDIR__}\..\..\..\.."
!endif
!ifndef APP_EXE
  !define APP_EXE "${__FILEDIR__}\..\target\release\chaos-x-code.exe"
!endif
!ifndef WEBVIEW2_DLL
  !define WEBVIEW2_DLL "${__FILEDIR__}\..\target\release\WebView2Loader.dll"
!endif
!ifndef LICENSE_FILE
  !define LICENSE_FILE "${ROOT}\LICENSE.txt"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "${ROOT}\branding\icon.ico"
!endif
!ifndef HEADER_BMP
  !define HEADER_BMP "${ROOT}\branding\installer-header.bmp"
!endif
!ifndef SIDEBAR_BMP
  !define SIDEBAR_BMP "${ROOT}\branding\installer-sidebar.bmp"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "${ROOT}\release\ChaosXCode_Setup_v${APP_VERSION}.exe"
!endif

!define APP_NAME "Chaos X Code"
!define APP_ID "com.chaosxcode.app"
!define APP_PUBLISHER "Chaos X Code"
!define APP_EXE_NAME "chaos-x-code.exe"
!define APP_REGKEY "Software\ChaosXCode"
!define UNINST_REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"

; 品牌配色（RRGGBB）
!define BRAND_BG "0B0F17"
!define BRAND_TEXT "E5E7EB"

Name "${APP_NAME}"
BrandingText "${APP_NAME} v${APP_VERSION} · 本地优先的 AI 编程工作台"
Caption "${APP_NAME} v${APP_VERSION} 安装向导"

OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\ChaosXCode"
InstallDirRegKey HKCU "${APP_REGKEY}" "InstallDir"
Icon "${ICON_FILE}"
WindowIcon on
ShowInstDetails show
ShowUninstDetails show
SetCompressor /SOLID lzma
CRCCheck on

; ---------- 版本信息资源 ----------
VIProductVersion "0.1.11.0"
VIAddVersionKey /LANG=2052 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "FileDescription" "${APP_NAME} 安装向导"
VIAddVersionKey /LANG=2052 "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Copyright (c) 2026 ${APP_PUBLISHER}"
VIAddVersionKey /LANG=2052 "OriginalFilename" "ChaosXCode_Setup_v${APP_VERSION}.exe"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WinVer.nsh"

; ============================================================================
;  MUI 外观（深色品牌主题）
; ============================================================================
!define MUI_ABORTWARNING
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"

!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${HEADER_BMP}"
!define MUI_HEADERIMAGE_UNBITMAP "${HEADER_BMP}"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${SIDEBAR_BMP}"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${SIDEBAR_BMP}"
!define MUI_BGCOLOR "${BRAND_BG}"
!define MUI_TEXTCOLOR "${BRAND_TEXT}"

; ---------- 欢迎页 ----------
!define MUI_WELCOMEPAGE_TITLE "欢迎安装 Chaos X Code"
!define MUI_WELCOMEPAGE_TEXT "本地优先的 Windows 桌面 AI 编程工作台与编码 Agent。$\r$\n$\r$\n· 模型请求统一经 Rust 后端代理，API Key 仅以 AES-256-GCM 加密保存在本机$\r$\n· 文件修改与终端命令执行前必须人工审批，可在 Diff 视图审查并一键回滚$\r$\n· 自动创建 $PROFILE\.chaos 用户配置目录（配置、会话、审计与加密 vault）$\r$\n$\r$\n本向导将把主程序安装到当前用户目录，无需管理员权限。$\r$\n点击“下一步”继续。"
!insertmacro MUI_PAGE_WELCOME

; ---------- 许可 / 隐私页 ----------
!define MUI_INNERTEXT_LICENSE_TOP "Chaos X Code 以 MIT 许可证发布，并附带中文隐私与数据说明。继续安装前请阅读以下条款："
!insertmacro MUI_PAGE_LICENSE "${LICENSE_FILE}"

; ---------- 组件页 ----------
!insertmacro MUI_PAGE_COMPONENTS

; ---------- 路径页 ----------
!define MUI_DIRECTORYPAGE_TEXT_TOP "Chaos X Code 将安装到以下目录。默认位置为当前用户目录，无需管理员权限；你也可以选择其他目录。"
!insertmacro MUI_PAGE_DIRECTORY

; ---------- 进度页 ----------
!insertmacro MUI_PAGE_INSTFILES

; ---------- 完成页 ----------
!define MUI_FINISHPAGE_TITLE "Chaos X Code 安装完成"
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_TEXT "Chaos X Code v${APP_VERSION} 已安装完成。$\r$\n已创建用户配置目录 .chaos：$PROFILE\.chaos$\r$\n配置、会话、审计日志与加密密钥均只保存在本机。$\r$\n点击“完成”结束安装。"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE_NAME}"
!define MUI_FINISHPAGE_RUN_TEXT "启动 Chaos X Code"
!define MUI_FINISHPAGE_SHOWREADME "$PROFILE\.chaos"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "打开 .chaos 配置目录"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!insertmacro MUI_PAGE_FINISH

; ---------- 卸载向导 ----------
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

; ---------- 语言（简体中文） ----------
!insertmacro MUI_LANGUAGE "SimpChinese"

; ============================================================================
;  组件描述
; ============================================================================
LangString DESC_SEC_MAIN      ${LANG_SIMPCHINESE} "主程序 chaos-x-code.exe、运行库、许可文件以及 %USERPROFILE%\.chaos 用户配置目录骨架。"
LangString DESC_SEC_DESKTOP   ${LANG_SIMPCHINESE} "在当前用户的桌面创建 “Chaos X Code” 快捷方式。"
LangString DESC_SEC_STARTMENU ${LANG_SIMPCHINESE} "在开始菜单创建 “Chaos X Code” 程序组（含卸载快捷方式）。"

; ============================================================================
;  初始化
; ============================================================================
; 应用内更新（Tauri updater 启动安装器时传入 /S /UPDATE /R [/ARGS ...]）
Var IsUpdate
Var UpdateRestart

Function .onInit
  SetShellVarContext current
  StrCpy $IsUpdate "0"
  StrCpy $UpdateRestart "0"

  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $IsUpdate "1"
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/R" $R1
  ${IfNot} ${Errors}
    StrCpy $UpdateRestart "1"
  ${EndIf}

  ${IfNot} ${AtLeastWin10}
    ${IfNot} ${Silent}
      MessageBox MB_OK|MB_ICONSTOP "Chaos X Code 需要 Windows 10 1809 或更高版本（x64）。"
    ${EndIf}
    Abort
  ${EndIf}

  Call CheckWebView2
FunctionEnd

; 检测 WebView2 Runtime；缺失时仅提示，不中止安装（Windows 11 已内置）。
Function CheckWebView2
  StrCpy $0 ""
  ReadRegStr $0 HKLM "SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" 0 +4
  ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" 0 +2
  ReadRegStr $0 HKCU "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
  StrCmp $0 "" 0 found
  ${IfNot} ${Silent}
    MessageBox MB_OK|MB_ICONEXCLAMATION "未检测到 Microsoft Edge WebView2 Runtime。$\r$\n$\r$\nChaos X Code 依赖 WebView2 渲染界面（Windows 11 已内置）。$\r$\n若启动后窗口空白，请从微软官网安装 WebView2 Runtime 后重试。"
  ${EndIf}
found:
FunctionEnd

; 创建 %USERPROFILE%\.chaos 目录骨架（不写 JSON，由应用启动时补全默认配置）。
Function InitChaosHome
  CreateDirectory "$PROFILE\.chaos"
  CreateDirectory "$PROFILE\.chaos\logs"
  CreateDirectory "$PROFILE\.chaos\cache"
  CreateDirectory "$PROFILE\.chaos\vault"
  CreateDirectory "$PROFILE\.chaos\themes"
  CreateDirectory "$PROFILE\.chaos\sessions"
  ${IfNot} ${FileExists} "$PROFILE\.chaos\README.txt"
    FileOpen $0 "$PROFILE\.chaos\README.txt" w
    FileWrite $0 "Chaos X Code user configuration directory$\r$\n"
    FileWrite $0 "==========================================$\r$\n$\r$\n"
    FileWrite $0 "Created automatically by the Chaos X Code installer.$\r$\n$\r$\n"
    FileWrite $0 "  config.json     app settings (theme, default provider/model)$\r$\n"
    FileWrite $0 "  providers.json  provider enable flags (no secrets)$\r$\n"
    FileWrite $0 "  projects.json   recently opened workspaces$\r$\n"
    FileWrite $0 "  chaos.db        SQLite database (threads, messages, tool calls, audit logs)$\r$\n"
    FileWrite $0 "  vault\          AES-256-GCM encrypted credentials (master.key + vault.json)$\r$\n"
    FileWrite $0 "  logs\           diagnostic logs (secrets redacted)$\r$\n"
    FileWrite $0 "  sessions\       session snapshots$\r$\n"
    FileWrite $0 "  cache\          local cache$\r$\n"
    FileWrite $0 "  themes\         custom themes$\r$\n$\r$\n"
    FileWrite $0 "Everything here stays on this machine. Uninstalling keeps this folder$\r$\n"
    FileWrite $0 "unless you explicitly choose to delete it.$\r$\n"
    FileClose $0
  ${EndIf}
FunctionEnd

; ============================================================================
;  安装区段
; ============================================================================
Section "Chaos X Code 主程序（必需）" SEC_MAIN
  SectionIn RO
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on

  ; 应用内更新：先结束仍在退出的旧进程，避免主程序文件被占用导致覆盖失败
  ${If} $IsUpdate == "1"
    nsExec::Exec `"$SYSDIR\taskkill.exe" /F /IM ${APP_EXE_NAME}`
    Pop $0
    Sleep 500
  ${EndIf}

  File /oname=${APP_EXE_NAME} "${APP_EXE}"
  File /oname=WebView2Loader.dll "${WEBVIEW2_DLL}"
  File /oname=LICENSE.txt "${LICENSE_FILE}"
  File /oname=icon.ico "${ICON_FILE}"

  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; 初始化用户 .chaos 目录骨架
  Call InitChaosHome

  ; 写入当前用户注册表（应用路径、版本与卸载入口）
  WriteRegStr HKCU "${APP_REGKEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_REGKEY}" "Version" "${APP_VERSION}"
  WriteRegStr HKCU "${APP_REGKEY}" "ChaosHome" "$PROFILE\.chaos"

  WriteRegStr HKCU "${UNINST_REGKEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${UNINST_REGKEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${UNINST_REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_REGKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${UNINST_REGKEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${UNINST_REGKEY}" "EstimatedSize" $0
SectionEnd

Section "创建桌面快捷方式" SEC_DESKTOP
  SetShellVarContext current
  CreateShortCut "$DESKTOP\Chaos X Code.lnk" "$INSTDIR\${APP_EXE_NAME}" "" "$INSTDIR\icon.ico" 0 SW_SHOWNORMAL "" "Chaos X Code — 本地优先的 AI 编程工作台"
SectionEnd

Section "创建开始菜单快捷方式" SEC_STARTMENU
  SetShellVarContext current
  CreateDirectory "$SMPROGRAMS\Chaos X Code"
  CreateShortCut "$SMPROGRAMS\Chaos X Code\Chaos X Code.lnk" "$INSTDIR\${APP_EXE_NAME}" "" "$INSTDIR\icon.ico" 0 SW_SHOWNORMAL "" "Chaos X Code — 本地优先的 AI 编程工作台"
  CreateShortCut "$SMPROGRAMS\Chaos X Code\卸载 Chaos X Code.lnk" "$INSTDIR\uninstall.exe" "" "$INSTDIR\icon.ico" 0
SectionEnd

; 应用内更新收尾：静默更新（/S /UPDATE /R）在文件替换完成后自动重启新版本。
; Tauri updater 启动安装器后主进程立即退出，因此这里直接拉起新安装的主程序。
Section "-UpdateRelaunch"
  ${If} $UpdateRestart == "1"
    ${If} ${Silent}
      Sleep 600
      Exec '"$INSTDIR\${APP_EXE_NAME}"'
    ${EndIf}
  ${EndIf}
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_MAIN} "$(DESC_SEC_MAIN)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_DESKTOP} "$(DESC_SEC_DESKTOP)"
  !insertmacro MUI_DESCRIPTION_TEXT ${SEC_STARTMENU} "$(DESC_SEC_STARTMENU)"
!insertmacro MUI_FUNCTION_DESCRIPTION_END

; ============================================================================
;  卸载
; ============================================================================
Section "Uninstall"
  SetShellVarContext current

  ; 交互卸载时询问是否一并删除 %USERPROFILE%\.chaos（默认保留）。
  ; 静默卸载（/S）不询问，始终保留用户配置目录。
  IfSilent keep_chaos
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "是否同时删除用户配置目录？$\r$\n$\r$\n$PROFILE\.chaos 保存着你的设置、会话、审计日志与加密密钥 vault。$\r$\n选择“否”将保留该目录（推荐），以后重新安装可继续使用；$\r$\n选择“是”将永久删除全部本地数据。" IDNO keep_chaos
  RMDir /r "$PROFILE\.chaos"
keep_chaos:

  ; 结束正在运行的主程序，释放文件占用
  nsExec::Exec `"$SYSDIR\taskkill.exe" /F /IM ${APP_EXE_NAME}`
  Pop $0

  ; 快捷方式
  Delete "$DESKTOP\Chaos X Code.lnk"
  RMDir /r "$SMPROGRAMS\Chaos X Code"

  ; 程序文件
  Delete "$INSTDIR\${APP_EXE_NAME}"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\LICENSE.txt"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"

  ; 注册表
  DeleteRegKey HKCU "${UNINST_REGKEY}"
  DeleteRegKey HKCU "${APP_REGKEY}"
SectionEnd

Function un.onInit
  SetShellVarContext current
FunctionEnd
