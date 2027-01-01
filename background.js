/**
 * Steam Epic Badge - Background Service Worker (v1.1.0)
 *
 * 职责：
 * 1. 三层数据融合：
 *    - 本地内置 data/epic_history.json（安装/更新时智能合并）
 *    - 远程最新 epic_history.json（每 12 小时静默同步：GitHub Raw 主 / jsDelivr 备）
 *    - Epic 实时限免 API（每 60 分钟刷新，按精确时间戳更新 current/upcoming/history 状态）
 * 2. 使用 ensureInitialized() Promise 锁消除 Service Worker 唤醒竞态
 * 3. 构建内存索引：
 *    - _indexBySteamAppId：支持单 steam_appid 与 steam_appids 合集数组，自动聚合多条赠送记录
 *    - _indexByNormalizedTitle：仅索引非 addon 条目，用于严格标准化同名兜底
 * 4. 向 content.js 提供 queryAppDetail / queryBatchByIds / getAllData / refresh 消息接口
 */

'use strict';

// ============================================================
// 常量定义
// ============================================================

const EPIC_API_URL =
  'https://store-site-backend-static-ipv4.ak.epicgames.com/freeGamesPromotions?locale=en-US&country=US&allowCountries=US';

const REMOTE_HISTORY_URLS = [
  'https://raw.githubusercontent.com/xpdfOband/steam-epic-badge/master/data/epic_history.json',
  'https://cdn.jsdelivr.net/gh/xpdfOband/steam-epic-badge@master/data/epic_history.json',
];

const LOCAL_HISTORY_PATH = 'data/epic_history.json';

const STORAGE_KEY = 'epic_games';
const STORAGE_KEY_LAST_EPIC_FETCH = 'epic_last_fetch';
const STORAGE_KEY_LAST_REMOTE_SYNC = 'epic_last_remote_sync';

const ALARM_EPIC_API = 'refresh-epic-free-games';
const ALARM_REMOTE_SYNC = 'sync-remote-history';

const EPIC_REFRESH_MINUTES = 60;
const REMOTE_SYNC_MINUTES = 12 * 60; // 12 小时
const EPIC_STALE_MS = 2 * 60 * 60 * 1000;
const REMOTE_STALE_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8000;

const EDITION_PATTERNS = [
  /:?\s*game of the year edition$/i,
  /:?\s*goty edition$/i,
  /:?\s*definitive edition$/i,
  /:?\s*complete edition$/i,
  /:?\s*platinum edition$/i,
  /:?\s*enhanced edition$/i,
  /:?\s*standard edition$/i,
  /:?\s*deluxe edition$/i,
  /:?\s*gold edition$/i,
  /:?\s*masterpiece edition$/i,
  /:?\s*celebration edition$/i,
  /:?\s*ultimate edition$/i,
  /:?\s*starter edition$/i,
  /:?\s*challenger edition$/i,
  /:?\s*desktop edition$/i,
  /:?\s*sunset edition$/i,
  /:?\s*midnight edition$/i,
  /:?\s*20 year celebration$/i,
  /:?\s*the final cut$/i,
  /:?\s*classic collection$/i,
  /:?\s*shadows edition$/i,
  /:?\s*special edition$/i,
];

// ============================================================
// L1 内存索引
// ============================================================

/** @type {Map<string, Array<object>>} steam_appid -> games[] */
const _indexBySteamAppId = new Map();

/** @type {Map<string, Array<object>>} strictNormalizedTitle -> non-addon games[] */
const _indexByNormalizedTitle = new Map();

/** @type {Map<string, object>} epic_id (lowercase) -> game */
const _indexByEpicId = new Map();

/** @type {Promise<void>|null} 初始化锁 */
let _initPromise = null;
let _indexReady = false;

// ============================================================
// 工具函数
// ============================================================

function log(level, ...args) {
  const prefix = '[EpicBadge]';
  if (level === 'error') {
    console.error(prefix, ...args);
  } else if (level === 'warn') {
    console.warn(prefix, ...args);
  } else {
    console.log(prefix, ...args);
  }
}

/**
 * 严格标准化游戏标题（仅用于精确键对比，不做子串包含）
 * @param {string} s
 * @returns {string}
 */
function normalizeTitleStrict(s) {
  if (!s || typeof s !== 'string') return '';
  return s
    .toLowerCase()
    .replace(/[™®©]/g, '')
    .replace(/[–—]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .trim();
}

/**
 * 去除常见版本后缀后标准化
 * @param {string} s
 * @returns {string}
 */
function stripEditionSuffix(s) {
  if (!s || typeof s !== 'string') return '';
  let t = s.trim().replace(/[™®©]/g, '');
  t = t.replace(/\s+[–—-]\s+/g, ': ');
  let prev;
  while (prev !== t) {
    prev = t;
    for (const pat of EDITION_PATTERNS) {
      t = t.replace(pat, '').replace(/[\s:\-–—]+$/g, '').trim();
    }
  }
  return t;
}

/**
 * 从单条游戏对象中提取所有关联的 Steam AppID（单 ID + 合集数组）
 * @param {object} game
 * @returns {Array<string>}
 */
function getGameSteamAppIds(game) {
  const ids = new Set();
  if (game && game.steam_appid !== null && game.steam_appid !== undefined && game.steam_appid !== '') {
    ids.add(String(game.steam_appid).trim());
  }
  if (game && Array.isArray(game.steam_appids)) {
    for (const id of game.steam_appids) {
      if (id !== null && id !== undefined && id !== '') {
        ids.add(String(id).trim());
      }
    }
  }
  return Array.from(ids);
}

/**
 * 标准化日期字符串为 YYYY-MM-DD
 * @param {string} dateStr
 * @returns {string}
 */
function toDateOnly(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  return dateStr.trim().slice(0, 10);
}

/**
 * 构造安全的 Epic 商店直达链接或搜索链接
 * @param {string} epicId
 * @param {string} title
 * @returns {string}
 */
function buildEpicUrl(epicId, title) {
  const rawSlug = String(epicId || '').trim().replace(/\/home$/i, '');
  const looksLikeHash = /^[a-f0-9]{24,}$/i.test(rawSlug);
  const looksLikePlaceholder = /^mystery-?game/i.test(rawSlug) || /generalaudience$/i.test(rawSlug);
  const isValidSlug =
    rawSlug &&
    !looksLikeHash &&
    !looksLikePlaceholder &&
    /^[a-z0-9][a-z0-9\-_]*$/i.test(rawSlug);

  if (isValidSlug) {
    return `https://store.epicgames.com/p/${encodeURIComponent(rawSlug)}`;
  }
  const q = String(title || '').trim();
  if (q) {
    return `https://store.epicgames.com/browse?q=${encodeURIComponent(q)}`;
  }
  return 'https://store.epicgames.com/free-games';
}

/**
 * 带超时的 fetch
 * @param {string} url
 * @param {object} options
 * @param {number} timeoutMs
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function setStorage(key, value) {
  return chrome.storage.local.set({ [key]: value });
}

async function getStorage(key) {
  const result = await chrome.storage.local.get(key);
  return result[key];
}

// ============================================================
// 索引构建与聚合查询
// ============================================================

/**
 * 从游戏数组构建内存索引
 * @param {Array<object>} games
 */
function buildIndex(games) {
  _indexBySteamAppId.clear();
  _indexByNormalizedTitle.clear();
  _indexByEpicId.clear();

  if (!Array.isArray(games)) {
    _indexReady = true;
    return;
  }

  for (const game of games) {
    if (!game || typeof game !== 'object') continue;

    // 1. 按 Steam AppID 聚合（支持单 ID 与 steam_appids 合集）
    for (const appId of getGameSteamAppIds(game)) {
      if (!_indexBySteamAppId.has(appId)) {
        _indexBySteamAppId.set(appId, []);
      }
      _indexBySteamAppId.get(appId).push(game);
    }

    // 2. 按 epic_id 索引
    if (game.epic_id) {
      _indexByEpicId.set(String(game.epic_id).toLowerCase(), game);
    }

    // 3. 严格标准化标题索引（仅索引非 addon，避免道具包误命中本体）
    if (game.item_type !== 'addon' && game.title) {
      const exactKey = normalizeTitleStrict(game.title);
      if (exactKey) {
        if (!_indexByNormalizedTitle.has(exactKey)) {
          _indexByNormalizedTitle.set(exactKey, []);
        }
        _indexByNormalizedTitle.get(exactKey).push(game);
      }
    }
  }

  _indexReady = true;
  log(
    'log',
    `内存索引构建完成: ${_indexBySteamAppId.size} 个 AppID, ${_indexByNormalizedTitle.size} 个标题键, ${_indexByEpicId.size} 个 epic_id`
  );
}

/**
 * 合并一组匹配到同一 Steam 详情页的游戏条目
 * 去重并按开始日期倒序排列，保留每次赠送的版本名（editionTitle）与实时状态
 * @param {Array<object>} games
 * @param {Date} [nowDate]
 * @returns {object}
 */
function aggregateGamesResult(games, nowDate = new Date()) {
  const today = nowDate.toISOString().slice(0, 10);
  const dateMap = new Map();
  let isCurrentlyFree = false;
  let isUpcoming = false;
  const editionTitles = [];

  for (const game of games) {
    const cleanTitle = String(game.title || '').trim();
    if (cleanTitle && !editionTitles.includes(cleanTitle)) {
      editionTitles.push(cleanTitle);
    }

    if (game.status === 'current') isCurrentlyFree = true;
    if (game.status === 'upcoming') isUpcoming = true;

    for (const d of game.free_dates || []) {
      const start = toDateOnly(d.start);
      const end = toDateOnly(d.end);
      if (!start || !end) continue;

      // 若包含精确时间戳（由实时 API 写入），优先用时间戳判断窗口；否则按 Epic 固定切换窗口估算（UTC 15:00 - 16:00）
      const startTs = d.start_ts ? Date.parse(d.start_ts) : Date.parse(`${start}T15:00:00Z`);
      const endTs = d.end_ts ? Date.parse(d.end_ts) : Date.parse(`${end}T16:00:00Z`);
      const nowMs = nowDate.getTime();
      if (!Number.isNaN(startTs) && !Number.isNaN(endTs)) {
        if (startTs <= nowMs && nowMs < endTs) {
          isCurrentlyFree = true;
        } else if (startTs > nowMs) {
          isUpcoming = true;
        }
      } else {
        if (start <= today && today < end) {
          isCurrentlyFree = true;
        } else if (start > today) {
          isUpcoming = true;
        }
      }

      const key = `${start}_${end}_${normalizeTitleStrict(cleanTitle)}`;
      if (!dateMap.has(key)) {
        dateMap.set(key, {
          start,
          end,
          editionTitle: cleanTitle || null,
          epicUrl: buildEpicUrl(game.epic_id, cleanTitle),
        });
      }
    }
  }

  // 再按 start_end 去重（同一期赠送保留更具体的版本标题）
  const dedupedByRange = new Map();
  for (const entry of dateMap.values()) {
    const rangeKey = `${entry.start}_${entry.end}`;
    const existing = dedupedByRange.get(rangeKey);
    if (!existing) {
      dedupedByRange.set(rangeKey, entry);
    } else if (
      entry.editionTitle &&
      (!existing.editionTitle || entry.editionTitle.length > existing.editionTitle.length)
    ) {
      dedupedByRange.set(rangeKey, entry);
    }
  }

  // 按 start 倒序排列（最新在前）
  const freeDates = Array.from(dedupedByRange.values()).sort((a, b) =>
    b.start.localeCompare(a.start)
  );

  // 如果存在多条记录但全部未标记为 current，仅在确实处于窗口时标记 current
  const primaryGame = games[games.length - 1] || games[0];
  const primaryTitle = String(primaryGame.title || '').trim();
  const isFree = isCurrentlyFree || isUpcoming || freeDates.length > 0;

  return {
    isFree,
    freeDates,
    source: 'epic',
    details: {
      title: primaryTitle,
      editionTitles,
      epic_id: primaryGame.epic_id || '',
      steam_appid: primaryGame.steam_appid || null,
      epicUrl: buildEpicUrl(primaryGame.epic_id, primaryTitle),
      isCurrentlyFree,
      isUpcoming: !isCurrentlyFree && isUpcoming,
    },
  };
}

const EMPTY_RESULT = { isFree: false, freeDates: [], source: null, details: null };

/**
 * 详情页专用查询接口：
 * 1. 优先 O(1) AppID 命中（支持单 ID 及合集 steam_appids）
 * 2. 未命中时，仅允许非 addon 条目的严格标准化同名兜底（禁用子串包含防误判）
 * @param {{ appId?: string|number, pageTitle?: string }} params
 * @param {Date} [nowDate]
 * @returns {object}
 */
function queryAppDetailSync({ appId, pageTitle } = {}, nowDate = new Date()) {
  if (appId !== undefined && appId !== null && String(appId).trim() !== '') {
    const idKey = String(appId).trim();
    const byId = _indexBySteamAppId.get(idKey);
    if (byId && byId.length > 0) {
      return aggregateGamesResult(byId, nowDate);
    }
  }

  if (pageTitle && typeof pageTitle === 'string') {
    const exactKey = normalizeTitleStrict(pageTitle);
    if (exactKey) {
      const byTitle = _indexByNormalizedTitle.get(exactKey);
      if (byTitle && byTitle.length > 0) {
        return aggregateGamesResult(byTitle, nowDate);
      }
    }
  }

  return EMPTY_RESULT;
}

async function queryAppDetail(params) {
  await ensureInitialized();
  return queryAppDetailSync(params);
}

async function queryBatchByAppIds(appIds) {
  await ensureInitialized();
  const data = {};
  for (const appId of appIds) {
    data[appId] = queryAppDetailSync({ appId });
  }
  return data;
}

// ============================================================
// 数据合并逻辑
// ============================================================

/**
 * 规范化合并两份游戏数组（按 epic_id 或严格标准化标题匹配）
 * @param {Array<object>} baseGames
 * @param {Array<object>} incomingGames
 * @param {{ preferIncomingMeta?: boolean }} options
 * @returns {{ games: Array<object>, changed: boolean }}
 */
function mergeGameLists(baseGames, incomingGames, options = {}) {
  const { preferIncomingMeta = false } = options;
  const result = (baseGames || []).map((g) => ({
    ...g,
    title: String(g.title || '').trim(),
    free_dates: (g.free_dates || []).map((d) => ({ ...d })),
    steam_appids: Array.isArray(g.steam_appids) ? [...g.steam_appids] : undefined,
  }));

  const byEpicId = new Map();
  const byTitle = new Map();

  const register = (g) => {
    if (g.epic_id) byEpicId.set(String(g.epic_id).toLowerCase(), g);
    const tk = normalizeTitleStrict(g.title);
    if (tk) byTitle.set(tk, g);
  };
  result.forEach(register);

  let changed = false;

  for (const raw of incomingGames || []) {
    if (!raw || typeof raw !== 'object') continue;
    const title = String(raw.title || '').trim();
    if (!title) continue;

    const epicId = String(raw.epic_id || '').trim();
    const epicKey = epicId.toLowerCase();
    const titleKey = normalizeTitleStrict(title);

    const existing = (epicKey && byEpicId.get(epicKey)) || (titleKey && byTitle.get(titleKey));

    if (!existing) {
      const copy = {
        ...raw,
        title,
        epic_id: epicId,
        free_dates: (raw.free_dates || []).map((d) => ({ ...d })),
        status: raw.status || 'history',
      };
      if (Array.isArray(raw.steam_appids)) {
        copy.steam_appids = [...raw.steam_appids];
      }
      result.push(copy);
      register(copy);
      changed = true;
      continue;
    }

    // 合并 free_dates（按 start_end 去重）
    const existingDateMap = new Map();
    for (const d of existing.free_dates) {
      const k = `${toDateOnly(d.start)}_${toDateOnly(d.end)}`;
      existingDateMap.set(k, d);
    }
    for (const d of raw.free_dates || []) {
      const start = toDateOnly(d.start);
      const end = toDateOnly(d.end);
      if (!start || !end) continue;
      const k = `${start}_${end}`;
      if (!existingDateMap.has(k)) {
        const entry = { ...d, start, end };
        existing.free_dates.push(entry);
        existingDateMap.set(k, entry);
        changed = true;
      } else if (d.start_ts && !existingDateMap.get(k).start_ts) {
        existingDateMap.get(k).start_ts = d.start_ts;
        existingDateMap.get(k).end_ts = d.end_ts;
        changed = true;
      }
    }

    // 补充或更新元数据
    if (preferIncomingMeta) {
      if (raw.steam_appid && existing.steam_appid !== raw.steam_appid) {
        existing.steam_appid = raw.steam_appid;
        changed = true;
      }
      if (Array.isArray(raw.steam_appids) && raw.steam_appids.length > 0) {
        const mergedIds = Array.from(new Set([...(existing.steam_appids || []), ...raw.steam_appids]));
        if (JSON.stringify(mergedIds) !== JSON.stringify(existing.steam_appids || [])) {
          existing.steam_appids = mergedIds;
          changed = true;
        }
      }
      if (raw.item_type && existing.item_type !== raw.item_type) {
        existing.item_type = raw.item_type;
        changed = true;
      }
      if (epicId && !existing.epic_id) {
        existing.epic_id = epicId;
        byEpicId.set(epicKey, existing);
        changed = true;
      }
    } else {
      if (!existing.steam_appid && raw.steam_appid) {
        existing.steam_appid = raw.steam_appid;
        changed = true;
      }
      if ((!existing.steam_appids || existing.steam_appids.length === 0) && Array.isArray(raw.steam_appids)) {
        existing.steam_appids = [...raw.steam_appids];
        changed = true;
      }
      if (!existing.item_type && raw.item_type) {
        existing.item_type = raw.item_type;
        changed = true;
      }
    }
  }

  return { games: result, changed };
}

// ============================================================
// 三层数据获取
// ============================================================

async function loadLocalHistory() {
  try {
    const url = chrome.runtime.getURL(LOCAL_HISTORY_PATH);
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`加载本地数据失败: HTTP ${response.status}`);
    }
    const data = await response.json();
    return Array.isArray(data?.games) ? data : { games: [] };
  } catch (err) {
    log('error', '加载本地历史数据异常:', err);
    return { games: [] };
  }
}

/**
 * 从 GitHub Raw（主）或 jsDelivr（备）拉取最新 epic_history.json
 * @returns {Promise<boolean>} 是否成功同步
 */
async function syncRemoteHistory() {
  log('log', '开始同步远程最新 epic_history.json...');
  let remoteData = null;

  for (const url of REMOTE_HISTORY_URLS) {
    try {
      const resp = await fetchWithTimeout(url, { headers: { Accept: 'application/json' } });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const parsed = await resp.json();
      if (parsed && Array.isArray(parsed.games) && parsed.games.length > 0) {
        remoteData = parsed;
        log('log', `远程同步成功 (${url}): ${parsed.games.length} 条记录`);
        break;
      }
    } catch (err) {
      log('warn', `远程源拉取失败 (${url}):`, err.message);
    }
  }

  if (!remoteData) {
    log('warn', '所有远程源均不可用，保持现有缓存');
    return false;
  }

  const currentData = (await getStorage(STORAGE_KEY)) || { games: [] };
  const { games, changed } = mergeGameLists(currentData.games || [], remoteData.games, {
    preferIncomingMeta: true,
  });

  if (changed || !currentData.games || currentData.games.length === 0) {
    await setStorage(STORAGE_KEY, {
      games,
      last_updated: remoteData.last_updated || new Date().toISOString().slice(0, 10),
    });
    buildIndex(games);
    log('log', `远程数据已合并并重建索引: 共 ${games.length} 条`);
  }

  await setStorage(STORAGE_KEY_LAST_REMOTE_SYNC, Date.now());
  return true;
}

/**
 * 从 Epic API 获取当前免费与即将免费游戏
 * @param {Date} [nowDate]
 * @returns {Promise<Array<object>>}
 */
async function fetchCurrentFreeGames(nowDate = new Date()) {
  try {
    log('log', '正在请求 Epic 免费游戏 API...');
    const response = await fetchWithTimeout(EPIC_API_URL, {
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      throw new Error(`Epic API 返回 HTTP ${response.status}`);
    }

    const data = await response.json();
    const elements = data?.data?.Catalog?.searchStore?.elements ?? [];
    const freeGames = [];
    const nowMs = nowDate.getTime();

    for (const elem of elements) {
      const title = String(elem.title || '').trim();
      if (!title) continue;

      // 跳过纯 DLC / 道具包
      if (elem.offerType === 'ADD_ON') continue;

      const promotions = elem.promotions;
      if (!promotions) continue;

      const collectedDates = [];
      let isCurrent = false;
      let isUpcoming = false;

      for (const promoGroup of promotions.promotionalOffers ?? []) {
        for (const offer of promoGroup.promotionalOffers ?? []) {
          if (offer.discountSetting?.discountPercentage !== 0) continue;
          const startTs = Date.parse(offer.startDate);
          const endTs = Date.parse(offer.endDate);
          if (Number.isNaN(startTs) || Number.isNaN(endTs)) continue;
          if (startTs <= nowMs && nowMs < endTs) {
            isCurrent = true;
          } else if (startTs > nowMs) {
            isUpcoming = true;
          }
          collectedDates.push({
            start: toDateOnly(offer.startDate),
            end: toDateOnly(offer.endDate),
            start_ts: offer.startDate,
            end_ts: offer.endDate,
            type: 'giveaway',
          });
        }
      }

      for (const promoGroup of promotions.upcomingPromotionalOffers ?? []) {
        for (const offer of promoGroup.promotionalOffers ?? []) {
          if (offer.discountSetting?.discountPercentage !== 0) continue;
          const startTs = Date.parse(offer.startDate);
          const endTs = Date.parse(offer.endDate);
          if (Number.isNaN(startTs) || Number.isNaN(endTs)) continue;
          if (startTs <= nowMs && nowMs < endTs) {
            isCurrent = true;
          } else if (startTs > nowMs) {
            isUpcoming = true;
          }
          collectedDates.push({
            start: toDateOnly(offer.startDate),
            end: toDateOnly(offer.endDate),
            start_ts: offer.startDate,
            end_ts: offer.endDate,
            type: 'giveaway',
          });
        }
      }

      if (collectedDates.length === 0) continue;

      const mappingSlug =
        elem.offerMappings?.[0]?.pageSlug ||
        elem.catalogNs?.mappings?.[0]?.pageSlug ||
        '';
      const epicId = String(mappingSlug || elem.productSlug || elem.urlSlug || elem.offerId || '')
        .trim()
        .replace(/\/home$/i, '');

      freeGames.push({
        title,
        epic_id: epicId,
        steam_appid: null,
        free_dates: collectedDates,
        status: isCurrent ? 'current' : isUpcoming ? 'upcoming' : 'history',
      });
    }

    log('log', `Epic API 筛选出 ${freeGames.length} 款当前/即将免费游戏`);
    return freeGames;
  } catch (err) {
    log('error', '请求 Epic API 异常:', err);
    return [];
  }
}

/**
 * 刷新 Epic 实时限免状态
 * 关键修复：每次刷新先将所有旧条目重置为 history，再按最新 API 响应和时间戳重算状态
 */
async function refreshEpicFreeGames(nowDate = new Date()) {
  const epicGames = await fetchCurrentFreeGames(nowDate);
  const currentData = (await getStorage(STORAGE_KEY)) || { games: [] };
  const baseGames = Array.isArray(currentData.games) ? currentData.games : [];

  // 先重置所有旧的 current/upcoming 状态为 history（修复过期状态残留 Bug）
  for (const game of baseGames) {
    game.status = 'history';
  }

  let games = baseGames;
  if (epicGames.length > 0) {
    const merged = mergeGameLists(baseGames, epicGames, { preferIncomingMeta: false });
    games = merged.games;

    // 同步当前/即将免费状态
    for (const apiGame of epicGames) {
      const apiEpicKey = String(apiGame.epic_id || '').toLowerCase();
      const apiTitleKey = normalizeTitleStrict(apiGame.title);
      const match = games.find(
        (g) =>
          (apiEpicKey && g.epic_id && String(g.epic_id).toLowerCase() === apiEpicKey) ||
          (apiTitleKey && normalizeTitleStrict(g.title) === apiTitleKey)
      );
      if (match) {
        if (apiGame.status === 'current') {
          match.status = 'current';
        } else if (apiGame.status === 'upcoming' && match.status !== 'current') {
          match.status = 'upcoming';
        }
      }
    }
  }

  await setStorage(STORAGE_KEY, {
    games,
    last_updated: currentData.last_updated || nowDate.toISOString().slice(0, 10),
  });
  await setStorage(STORAGE_KEY_LAST_EPIC_FETCH, nowDate.getTime());
  buildIndex(games);
}

/**
 * 将本地内置 JSON 合并进 storage（扩展安装或版本升级时调用）
 */
async function mergeLocalHistoryIntoStorage() {
  const localData = await loadLocalHistory();
  const currentData = (await getStorage(STORAGE_KEY)) || { games: [] };
  const { games } = mergeGameLists(currentData.games || [], localData.games || [], {
    preferIncomingMeta: true,
  });
  await setStorage(STORAGE_KEY, {
    games,
    last_updated: localData.last_updated || new Date().toISOString().slice(0, 10),
  });
  buildIndex(games);
  log('log', `内置历史数据已合并: 共 ${games.length} 条记录`);
}

/**
 * 初始化 Promise 锁：保证任意查询前内存索引已就绪
 */
function ensureInitialized() {
  if (_indexReady) {
    return Promise.resolve();
  }
  if (_initPromise) {
    return _initPromise;
  }

  _initPromise = (async () => {
    try {
      const existing = await getStorage(STORAGE_KEY);
      if (!existing || !Array.isArray(existing.games) || existing.games.length === 0) {
        await mergeLocalHistoryIntoStorage();
      } else {
        buildIndex(existing.games);
      }

      // 确保定时闹钟存在
      if (chrome.alarms && chrome.alarms.get) {
        const epicAlarm = await chrome.alarms.get(ALARM_EPIC_API);
        if (!epicAlarm) {
          chrome.alarms.create(ALARM_EPIC_API, {
            delayInMinutes: EPIC_REFRESH_MINUTES,
            periodInMinutes: EPIC_REFRESH_MINUTES,
          });
        }
        const remoteAlarm = await chrome.alarms.get(ALARM_REMOTE_SYNC);
        if (!remoteAlarm) {
          chrome.alarms.create(ALARM_REMOTE_SYNC, {
            delayInMinutes: REMOTE_SYNC_MINUTES,
            periodInMinutes: REMOTE_SYNC_MINUTES,
          });
        }
      }

      // 异步检查是否需要刷新（不阻塞首屏查询）
      const now = Date.now();
      const lastEpic = (await getStorage(STORAGE_KEY_LAST_EPIC_FETCH)) || 0;
      const lastRemote = (await getStorage(STORAGE_KEY_LAST_REMOTE_SYNC)) || 0;

      if (now - lastRemote > REMOTE_STALE_MS) {
        syncRemoteHistory().catch((err) => log('warn', '后台远程同步失败:', err.message));
      }
      if (now - lastEpic > EPIC_STALE_MS) {
        refreshEpicFreeGames().catch((err) => log('warn', '后台 Epic API 刷新失败:', err.message));
      }
    } catch (err) {
      log('error', '初始化异常:', err);
      _indexReady = true;
    } finally {
      _initPromise = null;
    }
  })();

  return _initPromise;
}

// ============================================================
// 事件与消息监听
// ============================================================

if (typeof chrome !== 'undefined' && chrome.runtime) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const { action, payload } = message || {};

    switch (action) {
      case 'queryAppDetail': {
        queryAppDetail(payload || {})
          .then((data) => sendResponse({ success: true, data }))
          .catch((err) => {
            log('error', 'queryAppDetail 失败:', err);
            sendResponse({ success: false, error: err.message });
          });
        return true;
      }

      case 'queryBatchByIds': {
        const { appIds } = payload || {};
        if (!Array.isArray(appIds)) {
          sendResponse({ success: false, error: 'appIds must be an array' });
          return false;
        }
        queryBatchByAppIds(appIds)
          .then((data) => sendResponse({ success: true, data }))
          .catch((err) => {
            log('error', 'queryBatchByIds 失败:', err);
            sendResponse({ success: false, error: err.message });
          });
        return true;
      }

      case 'getAllData': {
        ensureInitialized()
          .then(async () => {
            const data = (await getStorage(STORAGE_KEY)) || { games: [] };
            const lastFetch = (await getStorage(STORAGE_KEY_LAST_EPIC_FETCH)) || null;
            const lastRemoteSync = (await getStorage(STORAGE_KEY_LAST_REMOTE_SYNC)) || null;
            sendResponse({
              totalGames: data.games.length,
              currentFree: data.games.filter((g) => g.status === 'current').length,
              upcoming: data.games.filter((g) => g.status === 'upcoming').length,
              history: data.games.filter((g) => g.status === 'history').length,
              lastFetch: lastFetch ? new Date(lastFetch).toISOString() : null,
              lastRemoteSync: lastRemoteSync ? new Date(lastRemoteSync).toISOString() : null,
            });
          })
          .catch((err) => sendResponse({ success: false, error: err.message }));
        return true;
      }

      case 'refresh': {
        Promise.allSettled([syncRemoteHistory(), refreshEpicFreeGames()])
          .then(() => sendResponse({ success: true }))
          .catch((err) => sendResponse({ success: false, error: err.message }));
        return true;
      }

      default:
        sendResponse({ success: false, error: `unknown action: ${action}` });
        return false;
    }
  });

  chrome.runtime.onStartup.addListener(() => {
    _indexReady = false;
    ensureInitialized();
  });

  chrome.runtime.onInstalled.addListener(async (details) => {
    log('log', '扩展已安装/更新:', details.reason);
    if (details.reason === 'install' || details.reason === 'update') {
      await mergeLocalHistoryIntoStorage();
      await Promise.allSettled([syncRemoteHistory(), refreshEpicFreeGames()]);
    }
    if (chrome.alarms && chrome.alarms.create) {
      chrome.alarms.create(ALARM_EPIC_API, {
        delayInMinutes: EPIC_REFRESH_MINUTES,
        periodInMinutes: EPIC_REFRESH_MINUTES,
      });
      chrome.alarms.create(ALARM_REMOTE_SYNC, {
        delayInMinutes: REMOTE_SYNC_MINUTES,
        periodInMinutes: REMOTE_SYNC_MINUTES,
      });
    }
  });

  if (chrome.alarms && chrome.alarms.onAlarm) {
    chrome.alarms.onAlarm.addListener(async (alarm) => {
      if (alarm.name === ALARM_EPIC_API) {
        await ensureInitialized();
        await refreshEpicFreeGames();
      } else if (alarm.name === ALARM_REMOTE_SYNC) {
        await ensureInitialized();
        await syncRemoteHistory();
      }
    });
  }

  // Service Worker 启动即触发初始化
  ensureInitialized();
}

// ============================================================
// 导出（供 Jest 测试用）
// ============================================================

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    normalizeTitleStrict,
    stripEditionSuffix,
    getGameSteamAppIds,
    buildEpicUrl,
    buildIndex,
    aggregateGamesResult,
    mergeGameLists,
    queryAppDetailSync,
    fetchCurrentFreeGames,
    refreshEpicFreeGames,
    syncRemoteHistory,
    ensureInitialized,
    _resetForTests: () => {
      _indexBySteamAppId.clear();
      _indexByNormalizedTitle.clear();
      _indexByEpicId.clear();
      _initPromise = null;
      _indexReady = false;
    },
  };
}
