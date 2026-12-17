# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。完整说明与截图见 [README.md](README.md)。

## [1.7.0] - 2026-12-17

### Changed
- 首页布局改为顶部导航栏 + 全宽内容区，移除左侧固定侧边栏，预览区域更大；调节面板宽度收窄为 310px。
- 壁纸页新增更多排序方式：Wallpaper Engine 支持下载时间（新→旧 / 旧→新）、文件大小（大→小 / 小→大）；本地壁纸支持名称 Z→A、大小（小→大）。
- 在壁纸页选择壁纸并跳转到首页预览后，再返回壁纸页会恢复之前的滚动位置。

## [1.6.2] - 2026-12-17

### Changed
- 清理仓库与发行包中的个人路径信息：Studio 预览示例项目改为通用路径，演示命令改为通用工坊 ID。
- 文档截图全部替换为通用示例壁纸与演示数据，不再包含个人 Wallpaper Engine 库内容。

## [1.6.1] - 2026-12-17

### Fixed
- 去掉会话头部 `.session-header-fade` 暗色渐变条，修复顶部残余黑条。
- 标题栏横向标签与左右渐隐遮罩改为半透明玻璃，不再出现黑块 / 黑条。
- 玻璃模糊为 0 时不再输出 `backdrop-filter`，修复 4K 动态壁纸上的 GPU 回读掉帧。

### Changed
- preload 的 `setMediaStyle` 增加样式签名缓存，避免巡检和热更新时重复写 DOM 样式。
- Studio 移除常驻 `backdrop-filter`，无模糊时预览关闭背景模糊，预览场景 DPR 限制为 1x，窗口失焦自动暂停预览。
- 软件图标替换为自定义图标（exe / 窗口 / Studio favicon / 品牌图标）。

## [1.6.0] - 2026-12-16

### Fixed
- 设置页内部容器全部透明，设置页本身改为半透明玻璃，壁纸可以透出。
- 移除玻璃描边与霓虹辉光，Composer 只保留干净的渐变玻璃与柔和阴影。

## [1.5.0] - 2026-12-16

### Added
- Studio 草稿模式：选择壁纸和调整参数先在首页预览，点击「应用到 OpenCode」后才写入并热更新。
- 首页左右两栏同屏预览与调节；恢复输入框圆角、自定义字体等外观控件。

### Fixed
- 会话头部与侧边栏历史 / 功能行改为透明或玻璃高亮，去掉残留黑条 / 黑色胶囊。
- 壁纸页与预设页联动草稿，不立即同步 OpenCode。

## [1.4.0] - 2026-12-16

### Added
- 首页预览按真实 OpenCode 1280×800 布局高还原；Wallpaper Engine 壁纸页支持分类筛选与排序。
- 场景清晰度自动跟随屏幕 DPI；偏移改为布局平移 + 放大，避免边缘黑边。

### Changed
- 侧边栏宽度固定为 204px。
- 注入 bootstrap 开启 GPU 栅格化 / 零拷贝 / 硬件视频解码等开关；旧配置自动迁移到 30 FPS + 自动高清 + 均衡画质。
- 场景「均衡」画质关闭 MSAA；Studio 隐藏 / 切页时暂停预览。

## [1.3.0] - 2026-12-16

### Added
- 全屏壁纸：单个 `position: fixed` 的 `.oct-global-layer` 铺满整个 OpenCode 窗口。
- 亮度遮罩与上下左右位置微调；Studio 改为 3 页简洁布局（首页 / 壁纸 / 预设）。
- 侧边栏、标题栏、设置页磨砂玻璃；旧 schema 1/2 配置自动迁移。

### Changed
- 场景默认「自动（高清）」渲染精度，均衡 / 高画质默认开启抗锯齿。

## [1.2.0] - 2026-12-16

### Added
- Wallpaper Engine 原生动态壁纸：视频以 HTTP Range 206 直接流式播放，不复制文件；场景由 webwallgl 在独立 iframe 中实时渲染。
- 场景性能控制（帧率 / 渲染精度 / 画质），支持 `postMessage` 暂停 / 恢复 / 调整参数。
- 预览图优先、离屏 / 隐藏自动暂停、ETag / 304、`we_index.json` 索引。

### Fixed
- Windows 下 Steam 库路径大小写不同导致的重复条目（库 + 工坊 ID 去重）。
- 场景项目正确识别为 `scene`；`--reset-all` 优先选择内置示例壁纸。

## [1.1.0] - 2026-12-16

### Added
- 飘落花瓣与暗角氛围纯 CSS 特效，Studio 开关、CLI 与预设均支持。
- Studio 随机搭配与 Wallpaper Engine 搜索过滤。

### Fixed
- 同名覆盖壁纸后通过 stamp / `?v=` 自动刷新预览与 OpenCode 图层。
- Studio「打开配置目录」改为调用系统文件管理器。
- 注入完成后清理临时 patched ASAR（约 250MB）；Wallpaper Engine 扫描加入 TTL 缓存。

## [1.0.0] - 2026-12-16

### Added
- 首个完整版本：ASAR 备份 / 注入 / 重打包 / 逐字节还原；本地媒体服务（Range 206 / SSE 热更新 / CORS）；沙箱 preload 壁纸与玻璃注入；5 槽位壁纸；液态玻璃；预设导入导出；Studio Web 工作台；Wallpaper Engine 桥接；进程保护与彻底卸载；CLI 与 Windows 批处理脚本；自动化测试。
