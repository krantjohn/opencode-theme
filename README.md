# OpenCode Theme Studio

**OpenCode Desktop 二次元主题注入器** —— 把 Wallpaper Engine 视频 / 场景壁纸铺满整个 OpenCode，配合液态玻璃侧边栏、输入框与设置页；自带桌面工作台，支持实时预览、热更新、一键恢复原版。

[![Release](https://img.shields.io/github/v/release/krantjohn/opencode-theme?display_name=tag&sort=semver)](https://github.com/krantjohn/opencode-theme/releases/latest)
[![CI](https://github.com/krantjohn/opencode-theme/actions/workflows/ci.yml/badge.svg)](https://github.com/krantjohn/opencode-theme/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-blue)

[下载最新版](https://github.com/krantjohn/opencode-theme/releases/latest) · [让 Agent 帮你安装](#让-agent-帮你安装懒人模式) · [更新记录](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

---

## 效果截图

![Studio 首页：实时预览与壁纸调整](docs/screenshots/studio-home.png)

| 壁纸库（Wallpaper Engine / 本地） | 预设管理 |
| --- | --- |
| ![壁纸库](docs/screenshots/studio-wallpapers.png) | ![预设](docs/screenshots/studio-presets.png) |

---

## 功能亮点

- **全屏壁纸**：一张图片或动态壁纸铺满整个 OpenCode 窗口，标题栏、侧边栏、主内容区背后都是同一张壁纸，不再出现黑色顶栏或残留示例图。
- **Wallpaper Engine 原生适配**
  - **视频壁纸**：直接以 HTTP `Range 206` 流式播放创意工坊原文件，不复制大文件、不占额外磁盘。
  - **场景壁纸**：内置 [webwallgl](https://www.npmjs.com/package/webwallgl)（MIT）WebGL 引擎，在独立 iframe 中实时渲染 `scene.pkg` / 松散场景，并加载 Wallpaper Engine 官方字体、贴图与着色器。
  - 自动扫描 Steam 库，只保存工坊 ID 引用，库更新后无需重新导入。
- **液态玻璃**：侧边栏、Composer 输入框、设置页与对话框使用半透明渐变 + 可选背景模糊；模糊设为 0 时完全不使用 `backdrop-filter`，4K 动态壁纸下也不掉帧。
- **壁纸微调**：亮度遮罩、上下 / 左右位置、适配方式（cover / contain / fill）、不透明度、模糊，全部先在 Studio 预览再应用。
- **外观与性能**：强调色 / 辅助色、输入框圆角、自定义字体、场景帧率（默认 30 FPS）、渲染精度（自动高清 / 1x / 2x）、画质档位（低 / 均衡 / 高）。
- **预设**：保存、应用、删除、导出为 `.opencode-theme.json`（内嵌本地壁纸）以及导入。
- **设置页中文汉化**：可选开关（默认开启），自动补齐 OpenCode 设置页里官方未翻译的英文（实验功能、模型角色、密钥、标题生成模型、配对 / 浏览器设置、快捷键命令等）；只作用于设置页，不改聊天内容、模型名和提供商名，可随时关闭。
- **安全可靠**：注入前自动备份官方 `app.asar` 为 `app.asar.orig.bak`，恢复时逐字节还原；OpenCode 更新覆盖后支持重新注入；OpenCode 运行中不会静默杀进程。
- **实时热更新**：媒体服务通过 SSE + 轮询推送主题变化，改颜色、位置、遮罩、换壁纸后立即生效，无需重启。
- **低开销**：预览图优先显示、视频 / 场景在隐藏或切走时自动暂停、场景渲染隔离在 iframe 中、preload 样式签名缓存避免重复写 DOM。

---

## 下载与安装

### 零依赖发行版（推荐）

1. 打开 [Releases](https://github.com/krantjohn/opencode-theme/releases/latest)，下载 `OpenCodeThemeStudio-win-x64.zip`（约 38 MB）。
2. 解压到任意目录，双击文件夹里的 **`OpenCodeThemeStudio.exe`**。
3. 在 Studio 左侧点击 **「重新注入 / 更新」**，确认重启 OpenCode；随后即可在首页选择壁纸并点击 **「应用到 OpenCode」**。

发行包已内置 Node.js、全部运行依赖、示例壁纸和使用说明，**不需要安装 Node.js / npm / .NET**。

### 让 Agent 帮你安装（懒人模式）

不想自己一步步操作？把下面这段提示词直接发给有终端权限的 AI Agent（OpenCode、Claude Code、Codex、Cursor 等），它会自动完成下载、解压、注入和状态验证：

```text
请帮我在这台 Windows 电脑上安装 OpenCode Theme Studio（OpenCode Desktop 的二次元主题注入器），按下面步骤执行：

1. 下载最新发行包并安装到 %LOCALAPPDATA%\Programs\OpenCodeThemeStudio：
   - 下载地址：https://github.com/krantjohn/opencode-theme/releases/latest/download/OpenCodeThemeStudio-win-x64.zip
   - 解压后把压缩包里的 OpenCodeThemeStudio 文件夹放到 %LOCALAPPDATA%\Programs\OpenCodeThemeStudio（如果已存在旧版本，替换程序文件即可；不要删除 %USERPROFILE%\.config\opencode-theme 里的用户配置、壁纸和预设）。
2. 先运行 `node\node.exe core\theme_engine.js --status` 检查 OpenCode 安装路径和注入状态：
   - 如果提示找不到 app.asar，先询问我 OpenCode 的安装目录，并把环境变量 OPENCODE_THEME_RESOURCES 设为该目录下的 resources 文件夹后再继续。
3. 安装注入：
   - 如果 OpenCode 没有运行：执行 `node\node.exe core\theme_engine.js --install`。
   - 如果 OpenCode 正在运行：绝对不要结束、杀死或重启 OpenCode 进程（可能中断我当前正在使用的会话）；改用下面的方式直接写入 app.asar，然后提醒我手动完全退出并重新打开 OpenCode：
     `node\node.exe -e "const p=require('path').join(process.argv[1],'core','auto_patcher.js');require(p).patchApp().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e);process.exit(1)})" "<安装目录>"`
4. 再次运行 `node\node.exe core\theme_engine.js --status`，确认 patch.installed 为 true，并检查 configDir 存在。
5. 启动 `<安装目录>\OpenCodeThemeStudio.exe` 打开工作台，让我可以看到界面。

限制：不要执行 --uninstall-completely、--force-kill，不要修改我的 OpenCode 配置、会话数据或系统安全软件；遇到权限、杀毒拦截或下载失败时停下来告诉我原因，不要绕过安全软件。

完成后请告诉我：安装目录、OpenCode 是否需要手动重启、以及接下来怎么选壁纸并应用到 OpenCode。
```

> 提示：如果 Agent 本身运行在 OpenCode 里，上面的提示词会让它绕过进程保护直接更新 `app.asar`，避免重启 OpenCode 把 Agent 自己关掉；更新完成后你手动重启一次 OpenCode 即可加载新注入。

### 环境要求

- Windows 10 / 11 x64
- OpenCode Desktop（已在 v2.5.1 实测）
- 可选：Steam + Wallpaper Engine（使用创意工坊动态壁纸时需要）
- WebView2 Runtime：Windows 11 自带；缺失时程序会自动改用默认浏览器打开 Studio

### 从源码运行

```powershell
git clone https://github.com/krantjohn/opencode-theme.git
cd opencode-theme
npm ci
node core/theme_engine.js --studio
```

需要 Node.js ≥ 22.12。浏览器会自动打开 `http://127.0.0.1:8326/`。

---

## 使用说明

Studio 只有三个页面，左侧固定显示注入状态与「重新注入 / 更新」「恢复原版」「彻底卸载」。

| 页面 | 用途 |
| --- | --- |
| **首页** | 实时预览 OpenCode 界面；调整壁纸遮罩 / 位置 / 适配、强调色、玻璃、场景性能与字体。所有修改先进入本地草稿，点击 **「应用到 OpenCode」** 才真正生效；也可以 **「放弃更改」**。 |
| **壁纸** | 浏览 Wallpaper Engine 动态壁纸或本地上传的图片 / 视频，支持搜索、分类筛选与排序（标题 / 类型 / 下载时间 / 文件大小）；点击 **「应用」** 只载入首页预览，确认后再应用到 OpenCode；返回壁纸页会保留刚才的滚动位置。 |
| **预设** | 保存当前草稿为预设，一键应用、导出、导入或删除。 |

> 提示：更换壁纸或调整参数后，先看首页预览，满意再点「应用到 OpenCode」。切到壁纸页或最小化 Studio 时，预览会自动暂停以节省资源。

---

## 命令行

```powershell
# 状态 / 注入 / 更新修复 / 恢复 / 卸载
node core/theme_engine.js --status
node core/theme_engine.js --install --restart
node core/theme_engine.js --reapply --restart
node core/theme_engine.js --restore-original
node core/theme_engine.js --uninstall-completely

# 更换本地 / 在线壁纸
node core/theme_engine.js --swap left "D:\Pictures\sakura.mp4" --dim 0.35 --fit cover
node core/theme_engine.js --set-slot left dim=0.5 offsetX=10 offsetY=-8 opacity=0.9
node core/theme_engine.js --set-theme accent=#ff7eb6 radius=18 glass.blur=12 performance.sceneFps=30
node core/theme_engine.js --set-localization zh=on   # 设置页中文汉化开关（zh=off 关闭）

# Wallpaper Engine（不复制文件）
node core/theme_engine.js --list-we
node core/theme_engine.js --swap-we left 1234567890

# 预设
node core/theme_engine.js --save-preset "樱花之夜"
node core/theme_engine.js --apply-preset "樱花之夜"
node core/theme_engine.js --export-preset "樱花之夜" "D:\sakura.opencode-theme.json"
node core/theme_engine.js --import-preset "D:\sakura.opencode-theme.json"

# 服务
node core/theme_engine.js --studio [--no-open]
```

`dev\bin\` 目录提供对应的 Windows 双击脚本（注入、恢复、卸载、打开 Studio、换壁纸、预设管理等）。

常用环境变量：

| 变量 | 说明 |
| --- | --- |
| `OPENCODE_THEME_CONFIG_DIR` | 配置目录，默认 `~/.config/opencode-theme` |
| `OPENCODE_THEME_RESOURCES` | OpenCode 的 `resources` 目录（自动探测失败时手动指定） |
| `OPENCODE_THEME_EXE` | OpenCode 可执行文件路径（`--restart` 用） |
| `OPENCODE_THEME_PORT` / `OPENCODE_THEME_STUDIO_PORT` | 媒体服务端口（默认 8325）/ Studio 端口（默认 8326） |
| `WE_ASSETS_DIR` | Wallpaper Engine 官方 `assets` 目录（默认自动探测） |

---

## 常见问题

**找不到 OpenCode / 注入失败？**
确认安装位置为标准路径；非标准安装请设置 `OPENCODE_THEME_RESOURCES` 指向 `...\resources`。注入时 OpenCode 正在运行会提示先退出或确认自动重启。

**注入后没变化？**
新的注入需要重启一次 OpenCode 才会加载；之后的参数修改和换壁纸会热更新。也可以在 Studio 里点一次「应用到 OpenCode」刷新样式。

**OpenCode 官方更新后主题消失？**
官方更新会覆盖 `app.asar`。在 Studio 点「重新注入 / 更新」或执行 `--reapply` 即可。

**Wallpaper Engine 场景壁纸黑屏 / 卡顿？**
少数依赖特殊脚本或专有特效的场景可能无法完整还原，此时会保留工坊预览图。卡顿时可在首页降低场景帧率、渲染精度或画质。

**壁纸太亮看不清字？**
在首页提高「亮度遮罩」或「玻璃不透明度」，也可以更换较暗的壁纸。

**设置页还有英文？**
在首页右侧打开「设置页中文汉化」并点击「应用到 OpenCode」；默认已开启。模型名、提供商名、插件名和快捷键本身保持原文。若刚更新到新版本，需要重启一次 OpenCode 加载新的 preload。

**如何彻底还原？**
Studio 左侧「恢复原版」只还原 `app.asar` 并保留配置；「彻底卸载」会还原原版并删除配置、壁纸和预设。

如果这里没有覆盖你的问题，欢迎提交 [Issue](https://github.com/krantjohn/opencode-theme/issues)。

---

## 已知限制与说明

- 仅正式支持 **Windows 10 / 11 x64**；macOS / Linux 未实机验证。
- Wallpaper Engine **网页（Web）类型** 壁纸暂不支持（安全与性能考虑），视频与场景已原生支持。
- 未实现多壁纸轮播、定时切换、自动视频封面抽取。
- 设置页汉化基于内置词典补全官方缺失翻译，仅覆盖设置界面文案；模型、提供商、插件等专有名称保持原文，OpenCode 大版本更新后可能需要补充新词条。
- 需要本机已安装对应字体才能使用自定义字体。
- 本项目仅读取本机已安装的 Wallpaper Engine 创意工坊文件，不包含其任何官方素材；`webwallgl` 以 MIT License 使用（见 `core/vendor/webwallgl.LICENSE`）。

---

## 开发与构建

```powershell
npm ci
npm test                 # 15 项自动化测试
npm run build-exe        # 重新编译 OpenCodeThemeStudio.exe（使用 Windows 自带 csc.exe）
npm run build-release    # 生成 dist/OpenCodeThemeStudio/ 与零依赖 zip
```

项目结构：

```text
core/         主题引擎、媒体服务、ASAR 注入器、Wallpaper Engine 桥接、preload 注入、场景运行时
studio/       Studio 本地服务、三页 Web UI、C# WebView2 启动器
dev/          构建脚本、Windows 批处理、自动化测试
assets/       应用图标
wallpapers/   内置示例壁纸
docs/         使用说明与截图
```

发布新版本：更新版本号与 `CHANGELOG.md`，提交后推送 `vX.Y.Z` 标签，GitHub Actions 会自动测试、构建并发布 Release。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

---

## 致谢与许可

- 注入思路参考开源项目 `antigravity-theme`。
- 场景渲染使用 [webwallgl](https://www.npmjs.com/package/webwallgl)（MIT）。
- 本项目基于 [MIT License](LICENSE) 开源；Wallpaper Engine 是 Kristjan Skutta 的软件，与本项目无隶属关系。
