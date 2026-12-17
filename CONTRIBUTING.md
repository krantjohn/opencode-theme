# Contributing / 参与贡献

感谢愿意一起改进 OpenCode Theme Studio！

## 开发环境

- Windows 10 / 11 x64
- Node.js ≥ 22.12（当前使用 24.x）
- OpenCode Desktop v2.5.1（用于真机验证；自动化测试使用合成的 ASAR 夹具，不需要安装 OpenCode）

```powershell
git clone https://github.com/krantjohn/opencode-theme.git
cd opencode-theme
npm ci
npm test
```

启动 Studio 开发服务：

```powershell
node core/theme_engine.js --studio
```

## 提交前检查

1. `npm test` 全部通过。
2. 涉及 CSS / preload / 注入逻辑时，说明验证过的 OpenCode 版本与 DOM 依据；优先在真实或隔离的 Electron 副本中验证，不要直接改坏用户正在运行的环境。
3. 不要提交 `node_modules/`、`dist/`、`studio/.cache/` 或本机配置 / 个人路径。
4. 修改用户可见功能时同步更新 `README.md` 与 `CHANGELOG.md`。

## 发布流程（维护者）

1. 更新 `package.json`、`package-lock.json`、`core/theme_engine.js` 的 `VERSION`、`studio/public/index.html` 版本号与 `CHANGELOG.md`。
2. 先运行 `npm test` 与 `npm run build-release`：**必须在本地构建**，同步更新本机 `dist\OpenCodeThemeStudio\`（快捷方式指向这里）与根目录 `OpenCodeThemeStudio.exe`，不要只依赖 GitHub Actions 云端构建。
3. 提交并打标签：`git tag vX.Y.Z && git push origin main --tags`。
4. 推送标签后 `.github/workflows/release.yml` 会在 Windows runner 上重新测试、构建并上传 `OpenCodeThemeStudio-win-x64.zip` 到 GitHub Releases；也可以手动执行 `gh release create vX.Y.Z dist/OpenCodeThemeStudio-win-x64.zip --generate-notes`。
5. 发布后确认本机 `dist\OpenCodeThemeStudio\studio\public\index.html` 的版本号与新版本一致，并启动一次 `dist\OpenCodeThemeStudio\OpenCodeThemeStudio.exe` 验证界面已更新。

## 安全说明

- 注入器会修改 OpenCode Desktop 的 `resources/app.asar`，首次修改前会自动备份为 `app.asar.orig.bak`。
- 请勿在 Issue / PR 中粘贴 API Key、token、私人路径或未打码的会话内容。
