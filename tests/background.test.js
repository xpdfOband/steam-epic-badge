/**
 * tests/background.test.js - background.js 核心索引、聚合与同步测试
 */

const bg = require('../background');

describe('background.js', () => {
  beforeEach(() => {
    bg._resetForTests();
  });

  test('normalizeTitleStrict strips trademarks, punctuation, and normalizes ampersand', () => {
    expect(bg.normalizeTitleStrict('Sid Meier’s Civilization® VI')).toBe('sidmeierscivilizationvi');
    expect(bg.normalizeTitleStrict('Bread & Fred')).toBe('breadandfred');
    expect(bg.normalizeTitleStrict('Tomb Raider: Game of the Year Edition')).toBe(
      'tombraidergameoftheyearedition'
    );
  });

  test('getGameSteamAppIds supports both steam_appid and steam_appids arrays', () => {
    expect(
      bg.getGameSteamAppIds({
        steam_appid: 38400,
        steam_appids: [38400, 38410, 38420],
      })
    ).toEqual(['38400', '38410', '38420']);
  });

  test('buildEpicUrl returns direct product page for valid slug and search URL for hash/placeholder', () => {
    expect(bg.buildEpicUrl('payday-3', 'PAYDAY 3')).toBe('https://store.epicgames.com/p/payday-3');
    expect(bg.buildEpicUrl('cardpocalypse/home', 'Cardpocalypse')).toBe(
      'https://store.epicgames.com/p/cardpocalypse'
    );
    expect(bg.buildEpicUrl('ecb09cc5f55345e6bf6d3d9354c12876', '911 Operator')).toBe(
      'https://store.epicgames.com/browse?q=911%20Operator'
    );
    expect(bg.buildEpicUrl('mysterygame6', 'Dark and Darker')).toBe(
      'https://store.epicgames.com/browse?q=Dark%20and%20Darker'
    );
  });

  test('queryAppDetailSync aggregates multiple entries sharing same steam_appid and sorts descending', () => {
    bg.buildIndex([
      {
        title: 'World War Z',
        epic_id: 'world-war-z',
        steam_appid: 699130,
        status: 'history',
        free_dates: [{ start: '2020-03-26', end: '2020-04-02' }],
      },
      {
        title: 'World War Z Aftermath',
        epic_id: 'world-war-z-aftermath',
        steam_appid: 699130,
        status: 'history',
        free_dates: [{ start: '2025-02-20', end: '2025-02-27' }],
      },
    ]);

    const res = bg.queryAppDetailSync({ appId: 699130 }, new Date('2026-06-01T12:00:00Z'));
    expect(res.isFree).toBe(true);
    expect(res.freeDates).toHaveLength(2);
    expect(res.freeDates[0].start).toBe('2025-02-20');
    expect(res.freeDates[0].editionTitle).toBe('World War Z Aftermath');
    expect(res.freeDates[1].start).toBe('2020-03-26');
    expect(res.details.isCurrentlyFree).toBe(false);
  });

  test('queryAppDetailSync supports collection steam_appids', () => {
    bg.buildIndex([
      {
        title: 'Trine Classic Collection',
        epic_id: 'trine-classic-collection',
        steam_appid: 35700,
        steam_appids: [35700, 35720, 319910],
        status: 'history',
        free_dates: [{ start: '2025-12-30', end: '2025-12-31' }],
      },
    ]);

    const res = bg.queryAppDetailSync({ appId: 35720 }, new Date('2026-06-01T12:00:00Z'));
    expect(res.isFree).toBe(true);
    expect(res.details.title).toBe('Trine Classic Collection');
  });

  test('queryAppDetailSync falls back to strict normalized non-addon title match only (no substring)', () => {
    bg.buildIndex([
      {
        title: 'Control',
        epic_id: 'control',
        steam_appid: null,
        status: 'history',
        free_dates: [{ start: '2021-06-10', end: '2021-06-17' }],
      },
      {
        title: 'Apex Legends',
        epic_id: 'apex-addon',
        steam_appid: null,
        item_type: 'addon',
        status: 'history',
        free_dates: [{ start: '2024-08-08', end: '2024-08-15' }],
      },
    ]);

    // 精确同名命中非 addon
    expect(bg.queryAppDetailSync({ appId: 99999999, pageTitle: 'Control™' }).isFree).toBe(true);
    // 禁止子串误命中
    expect(bg.queryAppDetailSync({ appId: 99999998, pageTitle: 'Control Tower Simulator' }).isFree).toBe(
      false
    );
    // 禁止 addon 同名误命中本体
    expect(bg.queryAppDetailSync({ appId: 1172470, pageTitle: 'Apex Legends' }).isFree).toBe(false);
  });

  test('aggregateGamesResult honors exact timestamps for current and upcoming windows', () => {
    const games = [
      {
        title: 'Test Game',
        epic_id: 'test-game',
        steam_appid: 12345,
        status: 'current',
        free_dates: [
          {
            start: '2027-01-01',
            end: '2027-01-08',
            start_ts: '2027-01-01T16:00:00.000Z',
            end_ts: '2027-01-08T16:00:00.000Z',
          },
        ],
      },
    ];

    const during = bg.aggregateGamesResult(games, new Date('2027-01-02T12:00:00.000Z'));
    expect(during.details.isCurrentlyFree).toBe(true);
    expect(during.details.isUpcoming).toBe(false);
  });

  test('mergeGameLists merges free_dates without duplicates and updates missing steam_appid', () => {
    const base = [
      {
        title: 'PAYDAY 3',
        epic_id: 'payday-3',
        steam_appid: null,
        free_dates: [{ start: '2026-12-31', end: '2027-01-07' }],
        status: 'history',
      },
    ];
    const incoming = [
      {
        title: 'PAYDAY 3',
        epic_id: 'payday-3',
        steam_appid: 1272080,
        free_dates: [
          { start: '2026-12-31', end: '2027-01-07' },
          { start: '2027-06-01', end: '2027-06-08' },
        ],
        status: 'history',
      },
    ];

    const { games, changed } = bg.mergeGameLists(base, incoming, { preferIncomingMeta: true });
    expect(changed).toBe(true);
    expect(games).toHaveLength(1);
    expect(games[0].steam_appid).toBe(1272080);
    expect(games[0].free_dates).toHaveLength(2);
  });
});
