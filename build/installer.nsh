; ============================================================================
; EVE-NG Desktop 安装器自定义脚本
;
; electron-builder 默认读取 build/installer.nsh（nsis.include）。
; 目标：NSIS 向导先检测「已安装版本」，再明确告诉用户本次是
;       全新安装 / 升级 / 同版本重装 / 降级，而不是笼统的「安装」。
;
; 已安装版本来源：electron-builder 在卸载注册表键写入 DisplayVersion=${VERSION}。
; 卸载器编译阶段（BUILD_UNINSTALLER）不包含本文件的任何内容。
; ============================================================================
!ifndef BUILD_UNINSTALLER
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!ifmacrodef VersionCompareCall
!else
  !include "WordFunc.nsh"
!endif

; MUI2 欢迎页的控件变量由 MUI_WELCOMEPAGE_INTERFACE 声明，但该宏在 installer.nsi
; 里晚于本 include 执行；这里提前声明并置位保护标记，编译期才不会报未知变量。
!ifndef MUI_WELCOMEPAGE_INTERFACE
  !define MUI_WELCOMEPAGE_INTERFACE
  Var mui.WelcomePage
  Var mui.WelcomePage.Image
  Var mui.WelcomePage.Image.Bitmap
  Var mui.WelcomePage.Title
  Var mui.WelcomePage.Title.Font
  Var mui.WelcomePage.Text
!endif

Var eveInstalledVersion
Var eveInstalledHive
Var eveVersionRelation   ; 0=相同  1=已装版本更新  2=本安装包更新
Var eveAuthorLine        ; 维护者与官方仓库，安装器每页都显示

!macro customInit
  ; 升级安装前结束仍在运行的旧版应用（例如旧版主进程异常弹窗未关闭、exe 仍被占用）。
  ; 否则 NSIS 卸载旧版本时无法删除安装目录中的 exe，报 "Failed to uninstall old application files"。
  ExecWait 'taskkill /F /IM "EVE-NG Desktop.exe" /T' $2
  Sleep 400

  StrCpy $eveInstalledVersion ""
  StrCpy $eveInstalledHive ""
  StrCpy $eveVersionRelation "0"
  StrCpy $eveAuthorLine "维护者 NarakuEric（Caigou） · CC BY-NC-SA 4.0（禁止商用）\r\n官方仓库 https://github.com/NarakuEric/EVE-NG-Desktop\r\n致谢 EVE-NG Pro助手 wamoyu、Emulatedlab 论坛及 UNL-topology 作者 hbugs001"

  ; 所有用户安装写 HKLM，仅当前用户安装写 HKCU，两处都查
  ReadRegStr $0 HKLM "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
  ${If} $0 != ""
    StrCpy $eveInstalledVersion $0
    StrCpy $eveInstalledHive "HKLM"
  ${Else}
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
    ${If} $0 != ""
      StrCpy $eveInstalledVersion $0
      StrCpy $eveInstalledHive "HKCU"
    ${EndIf}
  ${EndIf}

  ${If} $eveInstalledVersion != ""
    ${VersionCompare} "$eveInstalledVersion" "${VERSION}" $eveVersionRelation
  ${EndIf}
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "EVE-NG Desktop 版本检测"
  !define MUI_WELCOMEPAGE_TEXT "正在检测已安装版本…"
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW eveWelcomeShow
  !insertmacro MUI_PAGE_WELCOME
!macroend

Function eveWelcomeShow
  ${If} $eveInstalledVersion == ""
    ${NSD_SetText} $mui.WelcomePage.Title "全新安装 EVE-NG Desktop"
    ${NSD_SetText} $mui.WelcomePage.Text "本安装包：v${VERSION}\r\n\r\n未检测到已安装版本，本次将进行全新安装。\r\n\r\n点击「下一步(N)」继续。\r\n\r\n$eveAuthorLine"
  ${ElseIf} $eveVersionRelation == "0"
    ${NSD_SetText} $mui.WelcomePage.Title "同版本重新安装"
    ${NSD_SetText} $mui.WelcomePage.Text "已安装版本：v$eveInstalledVersion\r\n本安装包：v${VERSION}\r\n\r\n版本相同，继续将重新安装（修复安装）。连接配置、外观设置与本地逻辑拓扑缓存保存在 %APPDATA%\\eve-ng-desktop，不会丢失。\r\n\r\n若只是想检查更新，可直接取消并打开应用顶栏的更新中心。\r\n\r\n$eveAuthorLine"
  ${ElseIf} $eveVersionRelation == "1"
    ${NSD_SetText} $mui.WelcomePage.Title "已安装版本比本安装包更新"
    ${NSD_SetText} $mui.WelcomePage.Text "已安装版本：v$eveInstalledVersion（$eveInstalledHive）\r\n本安装包：v${VERSION}\r\n\r\n继续会把现有版本回退到 v${VERSION}，一般不需要这样做。\r\n\r\n建议取消并打开应用顶栏的更新中心检查最新版本。\r\n\r\n$eveAuthorLine"
  ${Else}
    ${NSD_SetText} $mui.WelcomePage.Title "升级到 v${VERSION}"
    ${NSD_SetText} $mui.WelcomePage.Text "已安装版本：v$eveInstalledVersion（$eveInstalledHive）\r\n本次更新到：v${VERSION}\r\n\r\n检测到旧版本，本次为升级安装，将自动覆盖旧程序；%APPDATA%\\eve-ng-desktop 下的连接配置、外观设置与本地逻辑拓扑缓存会完整保留。\r\n\r\n点击「下一步(N)」开始升级。\r\n\r\n$eveAuthorLine"
  ${EndIf}
FunctionEnd
!endif
