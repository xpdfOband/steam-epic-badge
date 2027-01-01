# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2027-01-01

### Added
- 详情页面板支持多版本记录聚合、`steam_appids` 合集映射、版本备注及精准 Epic 商店/搜索链接
- `background.js` 增加 `ensureInitialized()` Promise 锁及每 12 小时静默同步远程 `epic_history.json`（GitHub Raw 主 / jsDelivr 备）
- `scripts/auto_update_epic_history.py` 新增 `offerMappings` slug 提取、跳过 `ADD_ON` 及 Steam 官方 API 高置信度精确校验匹配
- 新增 `scripts/lint.js`、`tests/background.test.js`、`tests/content.test.js`、`tests/data.test.js`

### Changed
- `manifest.json` 收敛 `content_scripts.matches` 至 `https://store.steampowered.com/app/*`，移除多余权限 `activeTab` 与未用域名
- `content.js` / `content.css` 移除商店列表页角标与废弃 popup 设置，全面改用纯 DOM API 构建详情页面板并优化挂载与 Observer 生命周期
- `scripts/build.js` 仅打包运行必需文件并生成 `steam-epic-badge-v1.1.0.zip`，排除 `.db` 与未引用 `utils/`
- 修复 `epic_history.json` 缺失 Steam AppID、URL 脏标题、合集 `steam_appids` 与 `addon` 分类标记
- 升级 `.github/workflows/test.yml`（监听 `master`/`main`，Node 20）与 `release.yml`

### Fixed
- 修复 `background.js` 中过期 `current`/`upcoming` 状态未重置回 `history` 的问题
- 修复 Service Worker 休眠唤醒时查询与初始化竞态问题

## [1.0.2] - 2026-07-03

### Fixed
- 修复启动时 Service Worker 数据未就绪导致角标不显示的问题
- background.js: 无论缓存是否过期，启动时都重建内存索引
- content.js: 增加空结果重试机制，首次查询全空时延迟 3 秒重试

## [1.0.1] - 2026-06-14
