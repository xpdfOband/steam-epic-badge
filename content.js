/**
 * Steam Epic Badge - Content Script (v1.1.0)
 * 仅作用于 Steam 游戏详情页（/app/<appid>/）
 * 在购买区上方注入纯 DOM 构建的 Epic Games 赠送记录面板
 */

(function () {
  'use strict';

  const PANEL_CLASS = 'epic-detail-panel';
  const PURCHASE_CONTAINER_SELECTORS = [
    '#game_area_purchase',
    '.game_area_purchase',
    '.game_area_purchase_game',
    '.game_area_purchase_game_wrapper',
  ];
  const TITLE_SELECTORS = ['#appHubAppName', '.apphub_AppName'];

  let observer = null;

  /**
   * 从 URL 提取 Steam AppID
   * @param {string} url
   * @returns {string|null}
   */
  function extractAppId(url) {
    if (!url) return null;
    const match = String(url).match(/\/app\/(\d+)/);
    return match ? match[1] : null;
  }

  /**
   * 从当前详情页提取游戏标题
   * @returns {string}
   */
  function extractPageTitle() {
    for (const sel of TITLE_SELECTORS) {
      const el = document.querySelector(sel);
      if (el && el.textContent && el.textContent.trim()) {
        return el.textContent.trim();
      }
    }
    return '';
  }

  /**
   * 格式化 YYYY-MM-DD 为中文年月日
   * @param {string} dateStr
   * @returns {string}
   */
  function formatDateCN(dateStr) {
    if (!dateStr) return '';
    const clean = String(dateStr).slice(0, 10);
    const parts = clean.split('-');
    if (parts.length === 3) {
      return `${parts[0]}年${parseInt(parts[1], 10)}月${parseInt(parts[2], 10)}日`;
    }
    return clean;
  }

  /**
   * 构造安全的 https 链接（防 XSS / 非法协议）
   * @param {string} url
   * @returns {string}
   */
  function sanitizeUrl(url) {
    if (typeof url === 'string' && /^https:\/\/store\.epicgames\.com\//i.test(url)) {
      return url;
    }
    return 'https://store.epicgames.com/free-games';
  }

  /**
   * 查找购买区挂载点
   * @returns {Element|null}
   */
  function findPurchaseContainer() {
    for (const sel of PURCHASE_CONTAINER_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  /**
   * 创建文本节点包裹的元素
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  /**
   * 使用纯 DOM API 构建 Epic 赠送记录面板（零 innerHTML 拼接，防 XSS）
   * @param {object} gameData
   * @returns {HTMLElement}
   */
  function buildDetailPanel(gameData) {
    const freeDates = Array.isArray(gameData.freeDates) ? gameData.freeDates : [];
    const details = gameData.details || {};
    const count = freeDates.length;
    const isCurrentlyFree = Boolean(details.isCurrentlyFree);
    const isUpcoming = !isCurrentlyFree && Boolean(details.isUpcoming);
    const primaryTitle = String(details.title || '').trim();
    const epicUrl = sanitizeUrl(details.epicUrl);

    const panel = el('section', PANEL_CLASS);
    panel.setAttribute('aria-label', 'Epic Games 赠送记录');

    // 头部
    const header = el('div', 'epic-detail-header');
    const iconWrap = el('span', 'epic-detail-icon');
    const logoImg = document.createElement('img');
    logoImg.className = 'epic-detail-logo';
    logoImg.src =
      typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getURL
        ? chrome.runtime.getURL('icons/epic-games.jpg')
        : 'icons/epic-games.jpg';
    logoImg.alt = 'Epic Games';
    iconWrap.appendChild(logoImg);

    header.appendChild(iconWrap);
    header.appendChild(el('span', 'epic-detail-title', 'Epic Games 赠送记录'));
    if (count > 0) {
      header.appendChild(el('span', 'epic-detail-count', `${count} 次`));
    }
    panel.appendChild(header);

    // 主体
    const body = el('div', 'epic-detail-body');

    if (count > 0) {
      const datesWrap = el('div', 'epic-detail-dates');
      freeDates.forEach((d, idx) => {
        const row = el('div', `epic-detail-date-row${idx === 0 ? ' latest' : ''}`);
        row.appendChild(el('span', 'epic-detail-date-dot'));
        const rangeText = `${formatDateCN(d.start)} - ${formatDateCN(d.end)}`;
        row.appendChild(el('span', 'epic-detail-date-range', rangeText));

        if (idx === 0) {
          row.appendChild(
            el('span', 'epic-detail-date-badge', isCurrentlyFree ? '免费中' : isUpcoming ? '即将免费' : '最近')
          );
        }

        // 若赠送的是特定版本或合集名，显示版本备注
        const edTitle = d.editionTitle ? String(d.editionTitle).trim() : '';
        if (
          edTitle &&
          (freeDates.length > 1 || (primaryTitle && edTitle.toLowerCase() !== primaryTitle.toLowerCase()) || /edition|collection|bundle|goty|definitive|complete|platinum|enhanced|ultimate/i.test(edTitle))
        ) {
          row.appendChild(el('span', 'epic-detail-edition', edTitle));
        }

        datesWrap.appendChild(row);
      });
      body.appendChild(datesWrap);
    } else {
      body.appendChild(el('div', 'epic-detail-empty', '暂无赠送记录'));
    }

    if (isCurrentlyFree) {
      const statusLink = el('a', 'epic-detail-status', '现在免费！前往 Epic 限时领取 →');
      statusLink.href = epicUrl;
      statusLink.target = '_blank';
      statusLink.rel = 'noopener noreferrer';
      body.appendChild(statusLink);
    } else if (isUpcoming && freeDates.length > 0) {
      const upcomingEntry = freeDates[0];
      body.appendChild(
        el(
          'div',
          'epic-detail-upcoming',
          `即将免费：${formatDateCN(upcomingEntry.start)} - ${formatDateCN(upcomingEntry.end)}`
        )
      );
    }

    panel.appendChild(body);

    // 底部 Epic 商店页/搜索链接
    const footerLink = el('a', 'epic-detail-link', isCurrentlyFree || isUpcoming ? '前往 Epic 商店页 ↗' : '在 Epic 商店查看 ↗');
    footerLink.href = epicUrl;
    footerLink.target = '_blank';
    footerLink.rel = 'noopener noreferrer';
    panel.appendChild(footerLink);

    return panel;
  }

  /**
   * 尝试将面板挂载到购买区顶部，成功则断开 Observer
   * @param {object} gameData
   * @returns {boolean} 是否成功注入
   */
  function tryInjectPanel(gameData) {
    if (document.querySelector(`.${PANEL_CLASS}`)) {
      disconnectObserver();
      return true;
    }

    const purchaseContainer = findPurchaseContainer();
    if (!purchaseContainer) {
      return false;
    }

    const panel = buildDetailPanel(gameData);
    // 优先挂到 #game_area_purchase / .game_area_purchase 顶部，兼容无购买按钮/捆绑包场景
    if (purchaseContainer.id === 'game_area_purchase' || purchaseContainer.classList.contains('game_area_purchase')) {
      purchaseContainer.insertBefore(panel, purchaseContainer.firstChild);
    } else if (purchaseContainer.parentNode) {
      purchaseContainer.parentNode.insertBefore(panel, purchaseContainer);
    } else {
      return false;
    }

    disconnectObserver();
    return true;
  }

  function disconnectObserver() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  /**
   * 购买区域延迟加载时监听 DOM，注入成功即断开
   * @param {object} gameData
   */
  function observeForPurchaseArea(gameData) {
    if (document.querySelector(`.${PANEL_CLASS}`) || typeof MutationObserver === 'undefined' || !document.body) return;
    disconnectObserver();

    observer = new MutationObserver(() => {
      if (tryInjectPanel(gameData)) {
        disconnectObserver();
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
  }

  /**
   * 向 background.js 查询当前详情页游戏
   * @param {string} appId
   * @param {string} pageTitle
   * @param {number} retryCount
   */
  function queryDetailGame(appId, pageTitle, retryCount = 0) {
    if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
      return;
    }

    chrome.runtime.sendMessage(
      {
        action: 'queryAppDetail',
        payload: { appId, pageTitle },
      },
      (response) => {
        if (chrome.runtime.lastError) {
          if (retryCount < 3) {
            setTimeout(() => queryDetailGame(appId, pageTitle, retryCount + 1), 800 * (retryCount + 1));
          }
          return;
        }

        if (response && response.success && response.data && response.data.isFree) {
          if (!tryInjectPanel(response.data)) {
            observeForPurchaseArea(response.data);
          }
        }
      }
    );
  }

  function init() {
    const appId = extractAppId(window.location.href);
    if (!appId) return;

    const pageTitle = extractPageTitle();
    queryDetailGame(appId, pageTitle);
  }

  // 导出供单元测试使用
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      extractAppId,
      extractPageTitle,
      formatDateCN,
      sanitizeUrl,
      buildDetailPanel,
      tryInjectPanel,
      init,
    };
    return;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
