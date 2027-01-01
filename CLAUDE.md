# CLAUDE.md - Steam Epic Badge 项目指南

## 核心规则
- 提交前必须执行 `npm run lint`、`npm test`、`npm run build`
- 严禁在任何文件开头添加 UTF-8 BOM 头（会导致 Chrome 解析失败）
- 本项目已收敛为**仅适配 Steam 游戏详情页（`/app/*`）**，通过 **GitHub Releases 分发 `.zip` 离线包**

## 数据管理
- `data/epic_history.json` 是唯一运行时数据源（历史 + 当前免费 + 即将免费）
- F2P 游戏道具包/DLC 标记 `"item_type": "addon"` 并保持 `steam_appid: null`，不索引到标题兜底表
- 多游戏合集（如 Trine / Shadowrun / Q.U.B.E. / Fallout Classic）使用 `steam_appids` 数组关联多个 Steam AppID
- `scripts/auto_update_epic_history.py` 必须保持纯 Python 标准库零第三方依赖
- 校验 `steam_appid` 必须经 Steam 官方 API `store.steampowered.com/api/appdetails` 核验名称与类型，请求间隔 >=1s 防止 429

## 架构
- Manifest V3 扩展（无 popup，无商店列表页角标）
- `background.js`: Service Worker，三层数据融合（内置 JSON + 12h 远程 JSON 同步 + 60m Epic 实时 API）与 `ensureInitialized()` Promise 锁
- `content.js`: IIFE 格式（同时支持 Jest 导出），纯 DOM API 构建购买区上方 `.epic-detail-panel`，注入后断开 `MutationObserver`
- `scripts/build.js`: 仅打包运行必需文件，不包含 `.db` 与未引用的 `utils/`
