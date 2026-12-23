import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true });

test('a published service opens on its source coordinate and stays centered through deep zoom', async ({ page }) => {
  const requests = [];
  await page.route(/^https:\/\/(?:tiles\.maps\.eox\.at|data\.geopf\.fr|(?:imagery|basemap)\.nationalmap\.gov)\//, async route => {
    requests.push(new URL(route.request().url()));
    await route.fulfill({
      contentType: 'image/svg+xml',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#476"/></svg>'
    });
  });
  await page.goto('/#resource=paris-water-450019158', { waitUntil: 'domcontentloaded' });
  const trigger = page.locator('#resourcePanel [data-satellite]');
  await expect(trigger).toBeVisible();
  expect(requests).toHaveLength(0);
  await trigger.tap();
  const dialog = page.locator('dialog.satellite');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-coordinates]')).toHaveText('48.86001, 2.37232');
  const external = new URL(await dialog.locator('[data-external]').getAttribute('href'));
  expect(external.searchParams.get('center')).toBe('48.860012,2.372321');
  const current = dialog.locator('.satellite-pin.is-current');
  async function centered() {
    await expect(current).toBeVisible();
    const frame = await dialog.locator('.satellite__map').boundingBox();
    const marker = await current.boundingBox();
    expect(Math.abs(marker.x + marker.width / 2 - frame.x - frame.width / 2)).toBeLessThan(1.1);
    expect(Math.abs(marker.y + marker.height / 2 - frame.y - frame.height / 2)).toBeLessThan(1.1);
  }
  await centered();
  const zoom = dialog.locator('.leaflet-control-zoom-in');
  expect((await zoom.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await zoom.tap();
  await zoom.tap();
  await expect(zoom).toHaveAttribute('aria-disabled', 'true');
  await expect.poll(() => requests.some(url => url.host === 'data.geopf.fr' && url.searchParams.get('TILEMATRIX') === '19')).toBe(true);
  await centered();
  await dialog.locator('.satellite__map').focus();
  await page.keyboard.press('ArrowLeft');
  await dialog.locator('[data-center]').tap();
  await centered();
  await page.keyboard.press('Escape');
  await expect(dialog.locator('.satellite__selection')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('a held destination stays accessible without a satellite action or raw coordinate link', async ({ page }) => {
  await page.goto('/#resource=philly-food-335', { waitUntil: 'domcontentloaded' });
  const panel = page.locator('#resourcePanel');
  await expect(panel.locator('#resourcePanelHeading')).toBeVisible();
  await expect(panel.locator('[data-satellite], a[href*="google.com/maps"], a[href*="maps.apple.com"]')).toHaveCount(0);
  await expect(panel.locator('a[href^="https://"]').first()).toBeVisible();
});
