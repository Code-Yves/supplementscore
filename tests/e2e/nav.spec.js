const { test, expect } = require('@playwright/test');
const { install, goto } = require('./helpers');

const EXPLORE = [
  ['Browse', '/browse.html'],
  ['Conditions', '/condition/'],
  ['Compare', '/compare/index.html'],
  ['Research', '/#research'],
];
const ABOUT = [
  ['About', '/about.html'],
  ['Verified brands', '/brands.html'],
];
const LEGAL = [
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
  for (const [name, href] of EXPLORE.concat(ABOUT).concat(LEGAL)) {
    const link = footer.getByRole('link', { name, exact: true });
    await expect(link).toHaveAttribute('href', href);
    const box = await link.boundingBox();
    expect(box, name + ' tap target').toBeTruthy();
    expect(box.height, name + ' height').toBeGreaterThanOrEqual(44);
  }
  await expect(footer.locator('a[href="mailto:editorial@supplementscore.org"]')).toHaveText('Contact');
  const weights = await footer.locator('.site-footer-col a, .site-footer-legal a').evaluateAll((links) => {
    return links.map((link) => getComputedStyle(link).fontWeight);
  });
  expect(weights.length).toBeGreaterThan(0);
  for (const weight of weights) expect(weight, 'footer links are regular weight').toBe('400');
  await expect(footer.locator('a[href="/search.html"]')).toHaveCount(0);
  await expect(footer.getByRole('link', { name: 'Search', exact: true })).toHaveCount(0);
  await expect(footer.locator('a[href="/evidence-guide.html"]')).toHaveCount(0);
  await expect(footer.locator('a[href="/transparency.html"]')).toHaveCount(0);
  await expect(footer.locator('a', { hasText: 'Topics' })).toHaveCount(0);
  await expect(footer.locator('a', { hasText: "How it's made" })).toHaveCount(0);
}

test('homepage keeps the trust strip, one h1, and a search-led hero', async ({ page }, testInfo) => {
  await goto(page, '/');
  await page.waitForSelector('#s-content .sc', { timeout: 60000 });
  await expectFooterNav(page);
  await expect(page.locator('h1')).toHaveCount(1);
  await expect(page.locator('#ix-hero-search')).toBeVisible();
  await expect(page.locator('.ix-paths')).toHaveCount(0);
  await expect(page.locator('.ix-hero a', { hasText: /^(Browse|Conditions|Compare|Research)$/ })).toHaveCount(0);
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

test('homepage search still opens the search page', async ({ page }) => {
  await goto(page, '/');
  await expect(page.locator('#ix-hero-form')).toHaveAttribute('action', 'search.html');
  await page.locator('#ix-hero-search').fill('magne');
  await page.locator('#ix-hero-form').evaluate((form) => form.requestSubmit());
  await page.waitForURL(/\/search\.html/);
  await expect(page.locator('#sr-q')).toBeVisible();
});

test('footer research opens the research view from home and a subpage', async ({ page }) => {
  await goto(page, '/');
  await page.waitForSelector('footer.site-footer');
  await page.locator('footer.site-footer a[href="/#research"]').click();
  await expect(page).toHaveURL(/#research/);
  await expect(page.locator('#research-view')).toBeVisible();
  await expect(page.locator('#rh-root')).toBeVisible();

  await goto(page, '/about.html');
  await page.waitForSelector('main.ab-wrap h1');
  await page.locator('footer.site-footer a[href="/#research"]').click();
  await expect(page).toHaveURL(/\/#research/);
  await expect(page.locator('#research-view')).toBeVisible();
});

test('desktop footer is a compact multi-column band', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'desktop footer layout');
  await goto(page, '/');
  await page.waitForSelector('footer.site-footer');
  const box = await page.evaluate(() => {
    const footer = document.querySelector('footer.site-footer');
    const brand = document.querySelector('.site-footer-brand-col').getBoundingClientRect();
    const explore = [...document.querySelectorAll('.site-footer-col')][0].getBoundingClientRect();
    const about = [...document.querySelectorAll('.site-footer-col')][1].getBoundingClientRect();
    return {
      height: Math.round(footer.getBoundingClientRect().height),
      brandRight: Math.round(brand.right),
      exploreLeft: Math.round(explore.left),
      aboutLeft: Math.round(about.left),
      sameRow: Math.abs(brand.top - explore.top) < 24 && Math.abs(explore.top - about.top) < 24,
    };
  });
  expect(box.height, JSON.stringify(box)).toBeLessThan(420);
  expect(box.sameRow, JSON.stringify(box)).toBe(true);
  expect(box.exploreLeft).toBeGreaterThan(box.brandRight - 8);
  expect(box.aboutLeft).toBeGreaterThan(box.exploreLeft);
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
