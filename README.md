# 备忘录 (Memo for Windows)

一款面向 Windows 10 / 11 的**纯本地离线备忘录桌面软件**，深度还原 iOS / macOS 备忘录的三栏交互与编辑体验，安装包体积不足 **400 KB**，开箱即用、零云端上传。

## 核心特性

### 1. 整理与浏览（对标 macOS / iPadOS 三栏设计）
- **三栏可调布局**：左侧文件夹与标签树（支持折叠与拖拽宽度）、中间列表/画廊视图（`Ctrl+1` / `Ctrl+2`）、右侧富文本编辑区。
- **层级文件夹与拖拽归档**：内置「所有备忘录」「备忘录」「最近删除（30 天自动清理）」，支持创建多级子文件夹并直接拖拽备忘录或文件夹归类。
- **标签浏览器 `#标签`**：正文中输入 `#灵感`、`#账号` 自动提取索引，支持侧边栏多标签交集筛选、全局重命名与移除标签。
- **智能文件夹**：支持按标签、清单状态、创建/编辑时间、置顶、锁定、附件、关键词等组合条件自动聚合。
- **置顶与按日期分组**：置顶区独立展示，其余自动按「今天 / 昨天 / 过去 7 天 / 过去 30 天 / 月份 / 年份」分组。
- **深浅色外观**：支持跟随 Windows 系统深浅色模式或手动切换，同步适配 Windows 11 沉浸式标题栏。

### 2. 编辑器（涵盖 iOS 17–27 特性）
- **段落与内联样式（Aa 面板）**：标题、小标题、副标题、正文、等宽代码块、块引用、三种列表（圆点 / 短划线 / 编号），以及 **iOS 18 五色双色调高亮**（紫、粉、橙、薄荷、蓝）。
- **圆形交互清单**：支持勾选后自动沉底，支持全部勾选、全部取消勾选、一键删除已勾选项。
- **可折叠章节（iOS 18）**：鼠标移至各级标题左侧即可点击箭头折叠或展开对应章节内容。
- **数学备忘录（iOS 18）**：支持变量定义与实时表达式求值（如输入 `月费 = 28`，下一行输入 `月费 * 12 =` 即提示结果，`Tab` 键一键填入，修改变量自动联动重算）。
- **双链与目录跳转（iOS 17 / 27）**：输入 `>>` 快速插入指向其他备忘录或当前备忘录章节标题的跳转链接。
- **表格、图片与信纸背景**：支持插入动态行列工具条表格、水平分隔线、粘贴剪贴板截图/拖入本地图片，以及 7 种横线与网格背景。

### 3. 隐私安全与开放格式
- **AES-256-GCM 备忘录密码锁**：采用 `PBKDF2-SHA256`（120,000 次迭代）包装密钥 + `AES-256-GCM` 逐篇加密。加锁后列表仅显示标题，正文、摘要与标签在磁盘上全程密文存储，支持密码提示与闲置超时自动上锁。
- **Markdown 导入与导出（iOS 26）**：支持导出 `.md` / `.txt` / `.html`、批量导入 `.md` / `.txt` 文件及原生打印。
- **程序与数据分离**：一键安装器支持自定义**程序安装路径**与**个人数据存储路径**，软件设置内也可随时迁移数据目录。

---

## 目录结构

```text
memo-windows/
├── VERSION                     # 全局唯一版本号源（如 0.0.2）
├── CHANGELOG.md                # 版本变更日志
├── .github/workflows/
│   └── build.yml               # GitHub Actions 自动构建与发版工作流
├── scripts/
│   ├── bump-version.ps1        # 一键升级版本号、打包、提交与打 Git Tag
│   ├── ensure-deps.ps1         # 自动拉取 WebView2 SDK、生成图标与版本程序集信息
│   ├── build-dev.ps1           # 构建开发便携版 (dist/portable)
│   └── build-installer.ps1     # 构建带版本号的 Setup 安装包与 Portable 绿色压缩包
└── src/
    ├── App/
    │   └── Program.cs          # C# WinForms + WebView2 原生宿主与本地存储桥接
    ├── Installer/
    │   ├── Setup.cs            # 单文件一键安装程序（支持双路径自由选择与环境检测）
    │   └── Uninstall.cs        # Windows 系统标准卸载程序（默认保护用户数据）
    └── WebUI/
        ├── index.html          # 应用主视图骨架
        ├── css/app.css         # Apple HIG 风格浅色/深色样式系统
        └── js/
            ├── util.js         # 图标库、Markdown 互转、数学求值引擎与通用弹窗组件
            ├── store.js        # 状态管理、原生桥接、AES-256-GCM 加解密与智能文件夹匹配
            ├── editor.js       # 富文本编辑器核心交互
            └── app.js          # 三栏导航、画廊、锁定、导入导出与设置控制器
```

---

## 本地编译与打包

无需安装 Visual Studio 或额外 SDK，在任何 **Windows 10 / 11** 电脑上打开 PowerShell 即可直接构建（使用系统内置 `.NET Framework csc.exe`，首次运行会自动从 NuGet 下载 `WebView2` 依赖至本地 `vendor/`）：

```powershell
# 1. 编译便携开发版并立即启动
powershell -ExecutionPolicy Bypass -File .\scripts\build-dev.ps1 -Run

# 2. 开启开发者工具调试模式启动
powershell -ExecutionPolicy Bypass -File .\scripts\build-dev.ps1 -Run -DevTools

# 3. 打包单文件安装程序 (dist\备忘录_Setup_v0.0.2.exe) 与绿色版压缩包 (dist\备忘录_Portable_v0.0.2.zip)
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
```

### 版本管理与一键发版

全项目版本号统一由根目录 `VERSION` 文件驱动（自动注入主程序、安装器、Windows「已安装的应用」注册表、软件内设置面板及安装包文件名）：

```powershell
# 升级补丁版本号（如 0.0.2 -> 0.0.3），并自动重新打包、提交和打 Git Tag
powershell -ExecutionPolicy Bypass -File .\scripts\bump-version.ps1 -Part patch -Build -Commit -Tag

# 或直接指定目标版本号
powershell -ExecutionPolicy Bypass -File .\scripts\bump-version.ps1 0.1.0 -Build -Commit -Tag
```

### 安装包静默参数（可选）

`备忘录_Setup_v*.exe` 除图形界面一键安装外，也支持命令行静默部署：

```powershell
.\dist\备忘录_Setup_v0.0.2.exe /S "/INSTALLDIR=D:\Apps\备忘录" "/DATADIR=D:\MemoData" /NOLAUNCH
```

---

## 常用快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl + N` | 新建备忘录 |
| `Ctrl + F` / `Ctrl + H` | 篇内查找 / 查找与替换 |
| `Ctrl + Shift + F` | 全局搜索所有备忘录 |
| `Ctrl + 1` / `Ctrl + 2` | 切换列表视图 / 画廊视图 |
| `Ctrl + Alt + S` | 显示 / 隐藏左侧文件夹栏 |
| `Ctrl + Shift + T / H / J / B / M` | 标题 / 小标题 / 副标题 / 正文 / 等宽样式 |
| `Ctrl + Shift + L` | 切换待办清单 |
| `Ctrl + Shift + 7 / 8 / 9` | 项目符号列表 / 短划线列表 / 编号列表 |
| `Ctrl + Shift + E` | 应用高亮颜色 |
| `Ctrl + K` | 插入网页、备忘录或本篇章节链接 |
| `Ctrl + Alt + T` | 插入表格 |
| `Ctrl + ,` | 打开设置 |
