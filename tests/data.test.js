/**
 * tests/data.test.js - data/epic_history.json 结构与质量校验
 */

const fs = require('fs');
const path = require('path');

describe('data/epic_history.json', () => {
  const histPath = path.join(__dirname, '..', 'data', 'epic_history.json');
  const raw = fs.readFileSync(histPath, 'utf8');
  const data = JSON.parse(raw);

  test('has no UTF-8 BOM', () => {
    const buf = fs.readFileSync(histPath);
    expect(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf).toBe(false);
  });

  test('contains valid game entries with clean titles and YYYY-MM-DD dates', () => {
    expect(Array.isArray(data.games)).toBe(true);
    expect(data.games.length).toBeGreaterThan(600);

    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    for (const game of data.games) {
      expect(typeof game.title).toBe('string');
      expect(game.title.trim().length).toBeGreaterThan(0);
      expect(game.title).toBe(game.title.trim());
      expect(game.title.startsWith('http')).toBe(false);

      if (game.steam_appid !== null && game.steam_appid !== undefined) {
        expect(Number.isInteger(game.steam_appid)).toBe(true);
        expect(game.steam_appid).toBeGreaterThan(0);
      }

      if (game.steam_appids !== undefined) {
        expect(Array.isArray(game.steam_appids)).toBe(true);
        for (const id of game.steam_appids) {
          expect(Number.isInteger(id)).toBe(true);
        }
      }

      expect(Array.isArray(game.free_dates)).toBe(true);
      expect(game.free_dates.length).toBeGreaterThan(0);
      for (const fd of game.free_dates) {
        expect(dateRe.test(fd.start)).toBe(true);
        expect(dateRe.test(fd.end)).toBe(true);
      }
    }
  });
});
