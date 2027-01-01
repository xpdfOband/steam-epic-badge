/**
 * tests/content.test.js - content.js 详情页面板渲染与 XSS 防护测试
 */

const content = require('../content');

describe('content.js', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  test('extractAppId extracts numeric app id from Steam detail URLs', () => {
    expect(content.extractAppId('https://store.steampowered.com/app/1272080/PAYDAY_3/')).toBe('1272080');
    expect(content.extractAppId('https://store.steampowered.com/app/699130')).toBe('699130');
    expect(content.extractAppId('https://store.steampowered.com/')).toBeNull();
  });

  test('formatDateCN formats ISO date strings', () => {
    expect(content.formatDateCN('2026-01-05')).toBe('2026年1月5日');
    expect(content.formatDateCN('2026-12-31T16:00:00Z')).toBe('2026年12月31日');
  });

  test('sanitizeUrl rejects non-Epic or javascript URLs', () => {
    expect(content.sanitizeUrl('javascript:alert(1)')).toBe('https://store.epicgames.com/free-games');
    expect(content.sanitizeUrl('https://evil.example.com/p/test')).toBe(
      'https://store.epicgames.com/free-games'
    );
    expect(content.sanitizeUrl('https://store.epicgames.com/p/payday-3')).toBe(
      'https://store.epicgames.com/p/payday-3'
    );
  });

  test('buildDetailPanel renders safely via DOM API without executing HTML in titles', () => {
    const panel = content.buildDetailPanel({
      isFree: true,
      freeDates: [
        {
          start: '2025-02-20',
          end: '2025-02-27',
          editionTitle: '<img src=x onerror=alert(1)> Aftermath',
        },
        {
          start: '2020-03-26',
          end: '2020-04-02',
          editionTitle: 'World War Z',
        },
      ],
      details: {
        title: 'World War Z',
        epicUrl: 'https://store.epicgames.com/p/world-war-z',
        isCurrentlyFree: true,
        isUpcoming: false,
      },
    });

    // 确保恶意字符串作为纯文本渲染，不会生成额外 img 标签
    expect(panel.querySelectorAll('img')).toHaveLength(1);
    expect(panel.querySelector('.epic-detail-count').textContent).toBe('2 次');
    expect(panel.querySelector('.epic-detail-edition').textContent).toContain('<img src=x');
    expect(panel.querySelector('.epic-detail-status').getAttribute('href')).toBe(
      'https://store.epicgames.com/p/world-war-z'
    );
  });

  test('tryInjectPanel mounts panel at top of #game_area_purchase and prevents duplicates', () => {
    document.body.innerHTML = '<div id="game_area_purchase"><div class="existing-box">Buy</div></div>';
    const data = {
      isFree: true,
      freeDates: [{ start: '2025-12-25', end: '2025-12-26', editionTitle: 'Test Game' }],
      details: {
        title: 'Test Game',
        epicUrl: 'https://store.epicgames.com/p/test-game',
        isCurrentlyFree: false,
        isUpcoming: false,
      },
    };

    expect(content.tryInjectPanel(data)).toBe(true);
    expect(content.tryInjectPanel(data)).toBe(true);

    const purchase = document.getElementById('game_area_purchase');
    expect(purchase.querySelectorAll('.epic-detail-panel')).toHaveLength(1);
    expect(purchase.firstChild.className).toBe('epic-detail-panel');
  });
});
