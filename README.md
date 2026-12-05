# Memo for Windows

一款可以离线使用的 Windows 备忘录。左栏选文件夹，中栏翻笔记，右栏接着写。会议记录、读书摘录和随手列的清单，都保存在自己的电脑上。

[获取 Windows 版](#获取-windows-版) · [从源码构建](#从源码构建) · [更新日志](CHANGELOG.md)

![Memo for Windows 的三栏工作区。左侧为文件夹和标签，中间为置顶笔记，右侧展开了一篇带清单的散步笔记。](docs/images/workspace.png)

## 获取 Windows 版

支持 **Windows 10 / 11，x64**。前往 [GitHub Releases](https://github.com/SnowBeatRain/memo-windows/releases/latest) 直接下载最新安装版或便携版（也可在 [Actions 构建页](https://github.com/SnowBeatRain/memo-windows/actions/workflows/build.yml?query=branch%3Amain) 下载主分支开发构建）。

| 使用方式 | 如何启动 |
| --- | --- |
| 安装版 | 运行 `Memo-Windows-Setup-v*.exe`。安装时可分别选择程序目录和笔记目录。 |
| 便携版 | 完整解压 `Memo-Windows-Portable-v*.zip` 到可写目录，双击其中的 `备忘录.exe`。 |

应用使用 Microsoft Edge WebView2 显示界面。若电脑缺少该运行时，安装版会联网下载。安装完成后，日常记录和整理都可以离线进行。

## 写一篇笔记

- **把会议记录变成待办。** 用标题划分议题，用清单记录行动项。勾选后可以让已完成项自动移到底部，收起已讨论的章节，继续记下一项。
- **在正文里算清预算。** 单独一行写下 `单价 = 28`，下一行输入 `单价 * 12 =`，按 `Tab` 填入结果 `336`。修改单价，已有结果会随之更新。
- **把相关资料放在手边。** 直接粘贴截图、拖入 PDF 内嵌预览或任意文件附件，打开涂鸦画板手绘草图，把网址存成书签预览卡片，或输入 `>>` 链接到另一篇笔记与本篇章节。
- **随时呼出快速备忘录。** 窗口关闭后可常驻系统托盘，在任意界面按 `Ctrl + Alt + N`（可在设置中更改）即可在屏幕右下角弹出速记小窗。

## 找回之前写的内容

给笔记加上 `#设计`、`#待读` 等标签，在侧栏点选多个标签就能找到同时匹配的笔记，也可以在「附件浏览」中集中查看所有照片涂鸦、PDF 文件与网页链接并一键定位原笔记。需要经常查看的内容可以建成智能文件夹，误删的笔记可在「最近删除」中保留 30 天，未加锁笔记还支持查看与恢复最近的历史版本。

| 常用操作 | 快捷键 |
| --- | --- |
| 新建笔记 | `Ctrl + N` |
| 全局搜索 | `Ctrl + Shift + F` |
| 篇内查找 / 替换 | `Ctrl + F` / `Ctrl + H` |
| 切换列表 / 画廊 | `Ctrl + 1` / `Ctrl + 2` |
| 切换待办清单 | `Ctrl + Shift + L` |
| 插入链接 | `Ctrl + K` |
| 全局呼出快速备忘录 | `Ctrl + Alt + N` |

## 数据与隐私

- **保存与备份。** 在设置中可查看或更改数据目录。笔记保存在 `store.json`，图片位于 `media/`。备份到其他位置时，请复制整个数据目录。
- **单篇加锁。** 笔记锁使用 AES-256-GCM 加密正文，标题仍可用于辨认笔记。图片附件单独存放，加锁前的正文也可能保留在上一版自动备份中。
- **导入与导出。** 支持直接解析导入 Apple 备忘录导出的 `.zip` 整包（如 `privacy.apple.com` 数据包）、导出目录、`.rtfd` / `.rtf`、带本地图片的 `.html` 与 Markdown，自动还原文件夹结构与附件；也可将单篇笔记导出为 Markdown、纯文本或 HTML。

## 从源码构建

桌面宿主使用 C# WinForms，编辑界面使用 HTML、CSS 和 JavaScript，通过 WebView2 调用本地文件操作。在 Windows x64 上从仓库根目录运行 PowerShell，脚本会调用 .NET Framework 编译器，并在首次构建时从 NuGet 下载 WebView2 SDK。

```powershell
# 编译并启动开发版
powershell -ExecutionPolicy Bypass -File .\scripts\build-dev.ps1 -Run

# 生成安装包和便携压缩包，输出到 dist 目录
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
```

<details>
<summary>调试、版本管理与静默安装</summary>

开发版支持 `-Run -DevTools`，可打开 WebView2 开发者工具。版本号来自 [VERSION](VERSION)，调整版本可使用 [bump-version.ps1](scripts/bump-version.ps1)。推送 `v*` 标签会触发 [GitHub 发布流程](.github/workflows/build.yml)。

静默安装时可以分别指定程序和数据目录。以下示例适用于 v0.0.3。

```powershell
.\dist\Memo-Windows-Setup-v0.0.3.exe /S "/INSTALLDIR=D:\Apps\备忘录" "/DATADIR=D:\MemoData" /NOLAUNCH
```

</details>
