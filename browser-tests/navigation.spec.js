import { test, expect } from '@playwright/test';

test('the compact header keeps Directory directly accessible in both languages', async ({ page }) => {
  await page.goto('/our-story');
  const directory = page.locator('.rwn-site-nav a[href="/directory"]');
  const menu = page.locator('.rwn-page-menu');
  const language = page.locator('[data-language-control] select');
  for (const [code, label] of [['en', 'Directory'], ['es', 'Directorio']]) {
    await language.selectOption(code);
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 700 });
      await expect(menu).not.toHaveAttribute('open', '');
      await expect(directory).toBeVisible();
      await expect(directory).toHaveAccessibleName(label);
      await directory.click({ trial: true });
    }
  }
  await directory.click();
  await expect(page).toHaveURL(/\/directory$/);
  await expect(directory).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(menu).not.toHaveAttribute('open', '');
  await expect(language).toHaveValue('es');
});
