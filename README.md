# Steam Epic Badge

Chrome / Edge 浏览器扩展（Manifest V3），在 **Steam 游戏详情页**购买区上方展示该游戏在 Epic Games 平台的免费赠送记录面板。

## 功能特性

- 仅注入 Steam 游戏详情页（`https://store.steampowered.com/app/*`），零商店列表页性能开销
- 购买区上方原生风格面板，展示历次 Epic 赠送日期、赠送次数、版本备注与当前/即将免费状态
- 支持同一 Steam AppID 多条记录聚合及合集映射（`steam_appids`）
- 三层数据融合：
  - 内置 `data/epic_history.json`（离线可用）
  - 每 12 小时静默同步仓库最新 `epic_history.json`（GitHub Raw 主 / jsDelivr 备）
  - 每 60 分钟请求 Epic 官方限免 API，精确判断免费窗口
- 纯 DOM API 渲染（无 `innerHTML` 拼接），直达 Epic 商店页或搜索页
- 通过 GitHub Releases 自动构建并分发 `.zip` 离线扩展包

## 安装方法（GitHub Releases 离线包）

1. 前往 [Releases](https://github.com/xpdfOband/steam-epic-badge/releases/latest) 下载最新的 `steam-epic-badge-vX.Y.Z.zip`
2. 解压到本地固定文件夹（不要解压后删除）
3. 打开 Chrome / Edge，访问 `chrome://extensions/`（或 `edge://extensions/`）
4. 开启右上角 **开发者模式**
5. 点击 **加载已解压的扩展程序**，选择解压后的文件夹

## 开发与校验

```bash
npm ci           # 安装测试依赖
npm run lint     # BOM、JS 语法、manifest 与 epic_history.json 校验
npm test         # 运行 Jest 单元测试
npm run build    # 生成精简 dist/ 与 steam-epic-badge-v<version>.zip
```

手动运行自动追新脚本（纯 Python 标准库，零依赖）：

```bash
python scripts/auto_update_epic_history.py
```

## 目录结构

```text
steam-epic-badge/
├── manifest.json                         # Manifest V3 配置（仅匹配 /app/*）
├── background.js                         # Service Worker（索引、聚合、三层同步）
├── content.js                            # 详情页面板注入脚本（纯 DOM API）
├── content.css                           # 详情页面板样式
├── data/
│   ├── epic_history.json                 # 唯一运行时数据源
│   └── steam_epic_games.db               # 历史辅助映射库（不打入发行包）
├── icons/                                # 扩展与面板图标
├── scripts/
│   ├── auto_update_epic_history.py       # GitHub Actions 定时追新与 Steam AppID 校验
│   ├── build.js                          # 精简构建与 .zip 打包
│   ├── lint.js                           # 语法、BOM 与数据校验
│   └── version.js                        # 版本号递增工具
└── tests/                                # Jest 单元测试
```

## 自动发版流程

1. 更新 `manifest.json`、`package.json` 版本号与 `CHANGELOG.md`
2. 提交并推送标签：`git tag v1.1.0 && git push origin master --tags`
3. `.github/workflows/release.yml` 自动执行 lint → test → build 并上传 `.zip` 至 GitHub Release

## 许可证

MIT License
