const { test, expect } = require('@playwright/test');
const { trackConsole } = require('./helpers');

async function barState(page) {
  return page.evaluate(() => {
    const bar = document.getElementById('sfbar-main');
    const rect = bar ? bar.getBoundingClientRect() : null;
    const tiles = bar ? [...bar.querySelectorAll('.cdd')].map((wrap) => ({
      label: ((wrap.querySelector('.cdd-lbl') || {}).textContent || '').trim(),
      desc: ((wrap.querySelector('.cdd-desc') || {}).textContent || '').trim(),
      action: ((wrap.querySelector('.cdd-action') || {}).textContent || '').trim(),
      examples: ((wrap.querySelector('.cdd-examples') || {}).textContent || '').replace(/\s+/g, ' ').trim(),
      h: Math.round((wrap.querySelector('.cdd-card') || wrap).getBoundingClientRect().height),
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
      expect(early.tiles.map((tile) => tile.label), 'shell tiles on first paint').toEqual(["What's your goal?", "Who's it for?", 'What do you want to read?']);
      expect(early.tiles.map((tile) => tile.desc)).toEqual([
        'Find supplements for your goals.',
        'Narrow results to your life stage.',
        'See what the research supports.',
      ]);
      expect(early.tiles.map((tile) => tile.action)).toEqual(['Choose a goal', 'Choose a group', 'Browse research']);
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
    expect(state.tiles.map((tile) => tile.label)).toEqual(["What's your goal?", "Who's it for?", 'What do you want to read?']);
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

  test('example shortcuts apply the matching filter', async ({ page }) => {
    const errors = trackConsole(page);
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForBar(page);
    await page.locator('#sfbar-main').scrollIntoViewIfNeeded();

    await page.locator('#cat-filter-wrap .cdd-ex', { hasText: 'Sleep' }).click();
    await page.waitForFunction(() => {
      const heading = document.querySelector('#s-content .pop-head-t');
      return heading && heading.textContent.indexOf('Sleep') !== -1;
    }, null, { timeout: 20000 });

    await page.locator('#pop-filter-wrap .cdd-ex', { hasText: 'Children' }).click();
    await page.waitForFunction(() => {
      const heading = document.querySelector('#s-content .pop-head-t');
      return heading && /children/i.test(heading.textContent);
    }, null, { timeout: 20000 });

    await page.locator('#art-filter-wrap .cdd-ex', { hasText: 'Guide' }).click();
    await page.waitForFunction(() => {
      const cards = [...document.querySelectorAll('#s-content .article-card')];
      return cards.length > 0 && cards.every((card) => card.getAttribute('data-category') === 'guide');
    }, null, { timeout: 20000 });

    const examples = await page.evaluate(() => {
      return [...document.querySelectorAll('#sfbar-main .cdd-examples')].map((el) => el.textContent.replace(/\s+/g, ' ').trim());
    });
    expect(examples).toEqual(['Sleep · Focus · Joints', 'Children · Pregnancy · 65+', 'Guide · Safety Alert · Top 10']);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('goal menu options keep the approved one-line descriptions', async ({ page }) => {
    const errors = trackConsole(page);
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForBar(page);
    const blurbs = await page.evaluate(() => {
      return [...document.querySelectorAll('#cat-filter-menu .cdd-item')].map((item) => ({
        name: ((item.querySelector('.art-name') || {}).textContent || '').replace(/\s*\(\d+\)\s*$/, '').trim(),
        blurb: ((item.querySelector('.art-blurb') || {}).textContent || '').trim(),
      }));
    });
    const expected = {
      Sleep: 'Falling asleep and staying asleep',
      Focus: 'Memory, attention, and mental clarity',
      Mood: 'Mood, stress, and anxious feelings',
      Energy: 'Daytime energy and less fatigue',
      Performance: 'Strength, muscle, and training output',
      Heart: 'Blood pressure, lipids, and circulation',
      Joints: 'Joint comfort, stiffness, and mobility',
      Gut: 'Digestion, regularity, and gut comfort',
      Immunity: 'Everyday immune support',
      'Blood sugar': 'Glucose, insulin, and metabolic health',
      Weight: 'Appetite and body composition',
      Skin: 'Skin, hair, and nails',
      Bone: 'Bone density and skeletal strength',
      Hormones: 'Hormone balance across life stages',
      Eyes: 'Vision and eye protection',
      Liver: 'Liver function and everyday liver support',
      Inflammation: 'Everyday inflammatory balance',
      Antioxidant: 'Oxidative stress and cellular defense',
      Migraine: 'Migraine frequency and headache support',
      UTI: 'Urinary tract support',
      Nerves: 'Nerve comfort and neuropathy support',
      Pregnancy: 'Prenatal support for mother and baby',
      Kids: 'Doses and safety for children',
    };
    expect(blurbs.map((row) => row.name)).toEqual(Object.keys(expected));
    for (const row of blurbs) expect(row.blurb, row.name).toBe(expected[row.name]);
    expect(errors, errors.join('\n')).toEqual([]);
  });

  test('tiles stay inside their cards and adapt across widths', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'width sweep uses the desktop project');
    const errors = trackConsole(page);
    await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForBar(page);

    const widths = [320, 375, 390, 430, 530, 640, 768, 900, 1024, 1280];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 });
      await page.locator('#sfbar-main').scrollIntoViewIfNeeded();
      const layout = await page.evaluate(() => {
        function lineCount(el) {
          const range = document.createRange();
          range.selectNodeContents(el);
          const tops = [...range.getClientRects()].map((rect) => Math.round(rect.top));
          return new Set(tops).size;
        }
        function box(el) {
          const rect = el.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
        }
        const search = document.querySelector('.ix-hero .ix-search') || document.getElementById('ix-hero-form');
        const bar = document.getElementById('sfbar-main');
        const heading = document.querySelector('.sfbar-heading, #sfbar-heading');
        const visibleHeading = [...document.querySelectorAll('body *')].some((el) => {
          if (el.closest('#sfbar-main') || el.children.length) return false;
          return (el.textContent || '').trim() === 'Find supplements by';
        });
        const cards = [...document.querySelectorAll('#sfbar-main .cdd-card')].map((card) => {
          const cardBox = box(card);
          const parts = [...card.querySelectorAll('.cdd-lbl, .cdd-desc, .cdd-examples, .cdd-ex, .cdd-btn, .cdd-action, .cdd-chev, .cdd-iconbox')];
          const overflow = parts.filter((part) => {
            const partBox = box(part);
            return partBox.left < cardBox.left - 1 || partBox.right > cardBox.right + 1 || partBox.top < cardBox.top - 1 || partBox.bottom > cardBox.bottom + 1;
          }).map((part) => part.className);
          const btn = card.querySelector('.cdd-btn');
          const action = card.querySelector('.cdd-action');
          const chev = card.querySelector('.cdd-chev');
          const actionBox = box(action);
          const chevBox = box(chev);
          return {
            width: cardBox.width,
            height: cardBox.height,
            btnBottom: box(btn).bottom,
            titleLines: lineCount(card.querySelector('.cdd-lbl')),
            overflow,
            chevronOverlap: chevBox.left < actionBox.right - 1 && chevBox.right > actionBox.left + 1 && chevBox.top < actionBox.bottom - 1 && chevBox.bottom > actionBox.top + 1,
            examples: card.querySelector('.cdd-examples').textContent.replace(/\s+/g, ' ').trim(),
          };
        });
        return {
          headingPresent: !!heading || visibleHeading,
          aria: bar.getAttribute('aria-label'),
          columns: getComputedStyle(bar).gridTemplateColumns.split(' ').length,
          scroll: document.documentElement.scrollWidth,
          client: document.documentElement.clientWidth,
          searchLeft: search ? search.getBoundingClientRect().left : null,
          barLeft: bar.getBoundingClientRect().left,
          searchRight: search ? search.getBoundingClientRect().right : null,
          barRight: bar.getBoundingClientRect().right,
          cards,
        };
      });

      expect(layout.headingPresent, width + ' heading text').toBe(false);
      expect(layout.aria, width + ' accessible name').toBe('Find supplements by');
      expect(layout.scroll, width + ' horizontal scroll').toBeLessThanOrEqual(layout.client + 1);
      expect(Math.abs(layout.barLeft - layout.searchLeft), width + ' left edge matches search').toBeLessThanOrEqual(1);
      expect(Math.abs(layout.barRight - layout.searchRight), width + ' right edge matches search').toBeLessThanOrEqual(1);
      expect(layout.cards, width + ' three tiles').toHaveLength(3);
      for (const card of layout.cards) {
        expect(card.overflow, width + ' tile overflow').toEqual([]);
        expect(card.chevronOverlap, width + ' chevron overlaps label').toBe(false);
      }
      expect(layout.cards.map((card) => card.examples)).toEqual([
        'Sleep · Focus · Joints',
        'Children · Pregnancy · 65+',
        'Guide · Safety Alert · Top 10',
      ]);

      if (width >= 800) {
        expect(layout.columns, width + ' three across').toBe(3);
        const heights = layout.cards.map((card) => card.height);
        const bottoms = layout.cards.map((card) => card.btnBottom);
        expect(Math.max(...heights) - Math.min(...heights), width + ' equal card heights').toBeLessThanOrEqual(1);
        expect(Math.max(...bottoms) - Math.min(...bottoms), width + ' buttons share a baseline').toBeLessThanOrEqual(1);
        for (const card of layout.cards) {
          expect(card.width, width + ' tile width').toBeGreaterThanOrEqual(239);
          expect(card.titleLines, width + ' title lines').toBeLessThanOrEqual(2);
        }
      } else {
        expect(layout.columns, width + ' stacked').toBe(1);
      }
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
