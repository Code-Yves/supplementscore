const { test, expect } = require('@playwright/test');
const { install, goto } = require('./helpers');

const EXPLORE = [
  ['Browse', '/browse.html'],
  ['Conditions', '/condition/'],
  ['Compare', '/compare/index.html'],
  ['Research', '/#research'],
  ['Search', '/search.html'],
];
const ABOUT = [
  ['About', '/about.html'],
  ['Evidence guide', '/evidence-guide.html'],
  ['Verified brands', '/brands.html'],
  ['Transparency', '/transparency.html'],
  ['Terms', '/terms.html'],
  ['Privacy', '/privacy.html'],
];

test.beforeEach(async ({ page }) => {
  await install(page);
});

async function expectFooterNav(page) {
  await expect(page.locator('header.ss-pagebar')).toHaveCount(0);
  await expect(page.locator('nav.site-nav[aria-label="Primary"]')).toHaveCount(0);
  const footer = page.locator('footer.site-footer');
  await expect(footer).toHaveCount(1);
  await expect(footer.getByRole('heading', { name: 'Explore' })).toBeVisible();
  await expect(footer.getByRole('heading', { name: 'About' })).toBeVisible();
  for (const [name, href] of EXPLORE.concat(ABOUT)) {
    const link = footer.getByRole('link', { name, exact: true });
    await expect(link).toHaveAttribute('href', href);
    const box = await link.boundingBox();
    expect(box, name + ' tap target').toBeTruthy();
    expect(box.height, name + ' height').toBeGreaterThanOrEqual(44);
  }
  await expect(footer.locator('a[href="mailto:editorial@supplementscore.org"]')).toHaveText('Contact');
  await expect(footer.locator('a', { hasText: 'Topics' })).toHaveCount(0);
  await expect(footer.locator('a', { hasText: "How it's made" })).toHaveCount(0);
}

test('homepage keeps the trust strip, one h1, and search-led paths', async ({ page }, testInfo) => {
  await goto(page, '/');
  await page.waitForSelector('#s-content .sc', { timeout: 60000 });
  await expectFooterNav(page);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('#ix-hero-search')).toBeVisible();
  await expect(page.locator('.ix-paths a')).toHaveCount(4);
  if (testInfo.project.name === 'desktop') {
    await expect(page.locator('.beta-bar')).toBeVisible();
  }
  const box = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(box.scroll, 'no horizontal scroll').toBeLessThanOrEqual(box.client);
});

test('inner pages keep a wordmark home link and grouped footer', async ({ page }) => {
  const pages = [
    ['/supplement/magnesium.html', 'h1.det-h1'],
    ['/a/the-10-most-studied-supplements-on-earth.html', 'main.ar-wrap h1'],
    ['/about.html', 'main.ab-wrap h1'],
    ['/privacy.html', 'h1'],
    ['/condition/recurrent-uti.html', 'h1'],
    ['/browse.html', 'h1'],
    ['/search.html', 'h1'],
  ];
  for (const [path, ready] of pages) {
    await goto(page, path);
    await page.waitForSelector(ready, { timeout: 60000 });
    await page.waitForFunction(() => {
      const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
      const full = links.find((link) => /styles\.css/.test(link.getAttribute('href') || ''));
      return !full || !!full.sheet;
    }, null, { timeout: 15000 });
    await expect(page.locator('a.ss-wordmark')).toHaveAttribute('href', '/');
    await expectFooterNav(page);
  }
});

test('footer search opens the search page', async ({ page }) => {
  await goto(page, '/about.html');
  await page.locator('footer.site-footer a[href="/search.html"]').click();
  await page.waitForURL(/\/search\.html/);
  await expect(page.locator('#sr-q')).toBeVisible();
});

test('article pages keep a footer landmark', async ({ page }) => {
  await goto(page, '/a/the-complete-beginner-s-guide-to-supplements-what-actually-works-in-2026.html');
  await page.waitForSelector('main.ar-wrap h1', { timeout: 60000 });
  await expect(page.locator('footer.site-footer')).toHaveCount(1);
  await expect(page.locator('footer.site-footer nav.site-footer-nav')).toBeVisible();
});

test('supplement pages show a one-line breadcrumb', async ({ page }) => {
  await goto(page, '/supplement/magnesium.html');
  await page.waitForSelector('h1.det-h1', { timeout: 60000 });
  const crumb = page.locator('nav.ssux-bc');
  await expect(crumb).toBeVisible();
  await expect(crumb.locator('a[href="/"]')).toHaveText('Home');
  await expect(crumb).toContainText('Magnesium');
});
