const { test, expect } = require('@playwright/test');
const { trackConsole } = require('./helpers');

async function barState(page) {
  return page.evaluate(() => {
    const bar = document.getElementById('sfbar-main');
    const rect = bar ? bar.getBoundingClientRect() : null;
    const tiles = bar ? [...bar.querySelectorAll('.cdd-btn')].map((btn) => ({
      label: ((btn.querySelector('.cdd-lbl') || {}).textContent || '').trim(),
      desc: ((btn.querySelector('.cdd-desc') || {}).textContent || '').trim(),
      h: Math.round(btn.getBoundingClientRect().height),
    })) : [];
    return {
      tiles,
      items: bar ? bar.querySelectorAll('.cdd-item').length : 0,
      height: rect ? Math.round(rect.height) : 0,
      ready: window.__ssHomeReady === true,
    };
  });
}

async function waitForBar(page) {
  await page.waitForSelector('#sfbar-main .cdd-btn', { timeout: 30000 });
  await page.waitForFunction(() => {
    const bar = document.getElementById('sfbar-main');
    return !!(bar && bar.querySelectorAll('.cdd-item').length >= 20 && window.__ssHomeReady === true);
  }, null, { timeout: 60000 });
}

test.describe('homepage filter bar load', () => {
  test('tiles paint and populate without a click, including reloads', async ({ page }) => {
    const errors = trackConsole(page);
    for (let i = 0; i < 4; i++) {
      await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      const early = await barState(page);
      expect(early.tiles.map((tile) => tile.label), 'shell tiles on first paint').toEqual(['Goal', 'Age & Sex', 'Research']);
      expect(early.height, 'bar has height before scripts finish').toBeGreaterThan(40);
      await waitForBar(page);
      const ready = await barState(page);
      expect(ready.items, 'options populated').toBeGreaterThan(20);
      expect(ready.tiles).toHaveLength(3);
    }
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForBar(page);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('slow network still fills the three menus', async ({ page }) => {
    const errors = trackConsole(page);
    const client = await page.context().newCDPSession(page);
    await client.send('Network.emulateNetworkConditions', {
      offline: false,
      downloadThroughput: 80 * 1024,
      uploadThroughput: 40 * 1024,
      latency: 250,
    });
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForBar(page);
    const state = await barState(page);
    expect(state.tiles.map((tile) => tile.label)).toEqual(['Goal', 'Age & Sex', 'Research']);
    expect(state.items).toBeGreaterThan(20);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('all three menus share the Research option structure and stay compact on desktop', async ({ page }, testInfo) => {
    const errors = trackConsole(page);
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForBar(page);
    await page.locator('#sfbar-main').scrollIntoViewIfNeeded();

    const structure = await page.evaluate(() => {
      return [...document.querySelectorAll('#sfbar-main .cdd')].map((wrap) => {
        const items = [...wrap.querySelectorAll('.cdd-item')];
        return {
          id: wrap.id,
          count: items.length,
          same: items.every((item) => item.querySelector('.art-name') && item.querySelector('.art-blurb')),
          sample: items[0] ? {
            nameWeight: getComputedStyle(itemName(items[0])).fontWeight,
            blurbColor: getComputedStyle(items[0].querySelector('.art-blurb')).color,
          } : null,
        };
        function itemName(item) { return item.querySelector('.art-name'); }
      });
    });
    expect(structure.map((row) => row.id)).toEqual(['cat-filter-wrap', 'pop-filter-wrap', 'art-filter-wrap']);
    for (const row of structure) {
      expect(row.count, row.id + ' options').toBeGreaterThan(5);
      expect(row.same, row.id + ' shared option markup').toBe(true);
      expect(Number(row.sample.nameWeight), row.id + ' bold name').toBeGreaterThanOrEqual(600);
      expect(row.sample.blurbColor, row.id + ' muted blurb').toBe('rgb(87, 83, 78)');
    }

    for (const id of ['cat-filter', 'pop-filter', 'art-filter']) {
      await page.evaluate((menuId) => document.querySelector('#' + menuId + '-wrap .cdd-btn').click(), id);
      const box = await page.evaluate((menuId) => {
        const menu = document.getElementById(menuId + '-menu');
        const rect = menu.getBoundingClientRect();
        return {
          open: menu.classList.contains('open'),
          width: rect.width,
          left: rect.left,
          right: rect.right,
          vw: window.innerWidth,
          position: getComputedStyle(menu).position,
        };
      }, id);
      expect(box.open, id + ' opens').toBe(true);
      expect(box.left, id + ' left edge').toBeGreaterThanOrEqual(-1);
      expect(box.right, id + ' right edge').toBeLessThanOrEqual(box.vw + 1);
      if (testInfo.project.name === 'desktop') {
        expect(box.position).toBe('absolute');
        expect(box.width).toBeLessThanOrEqual(420);
        expect(box.width).toBeGreaterThanOrEqual(280);
      } else {
        expect(box.position).toBe('static');
        expect(box.width).toBeGreaterThan(300);
      }
      await page.keyboard.press('Escape');
    }
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('old Goal and Symptom hashes still open the merged option', async ({ page }) => {
    const errors = trackConsole(page);
    const cases = [
      ['/#goal=Sleep', 'Sleep'],
      ['/#sx=Anxiety', 'Mood'],
      ['/#goal=Cardiovascular', 'Heart'],
      ['/?goal=Cognition', 'Focus'],
      ['/#filter=Hormone', 'Hormones'],
    ];
    for (const [url, label] of cases) {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await waitForBar(page);
      await page.waitForFunction((want) => {
        const heading = document.querySelector('#s-content .pop-head-t');
        return heading && heading.textContent.indexOf(want) !== -1;
      }, label, { timeout: 20000 });
    }
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('back from a subpage still shows the tiles', async ({ page }) => {
    const errors = trackConsole(page);
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForBar(page);
    await page.goto('/about.html', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.goBack({ waitUntil: 'domcontentloaded' });
    await waitForBar(page);
    const state = await barState(page);
    expect(state.tiles).toHaveLength(3);
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
