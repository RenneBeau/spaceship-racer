import { test, expect } from '@playwright/test';

test.use({ locale: 'fr-FR' });

test('Pip follows page transitions, blocks wallet actions and resumes the same step', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/presale');
  await page.locator('.tour-reopen').click();
  await page.locator('.pip-full-tour').click();
  const dialog = page.locator('.pip-tour');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('lang', 'en');
  await expect(page.locator('.pip-title')).toHaveText('Welcome aboard!');
  await page.locator('.pip-language').click();
  await expect(dialog).toHaveAttribute('lang', 'fr');
  await page.selectOption('.pip-chapters', { label: '2. Hangar' });
  await expect(page.locator('.pip-title')).toHaveText('Connecter Keplr', { timeout: 20000 });
  const wallet = page.locator('#connect');
  const rect = await wallet.boundingBox();
  const spot = await page.locator('.pip-spot').boundingBox();
  expect(spot.x).toBeLessThanOrEqual(rect.x);
  expect(spot.x + spot.width).toBeGreaterThanOrEqual(rect.x + rect.width);
  expect(spot.y + spot.height).toBeLessThan((await page.locator('.pip-panel').boundingBox()).y);
  await wallet.evaluate(button => button.addEventListener('click', () => { window.walletClicked = true; }));
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  expect(await page.evaluate(() => !!window.walletClicked)).toBe(false);
  await page.locator('.pip-next').click();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await page.reload();
  await page.locator('.tour-reopen').click();
  await page.locator('.pip-full-tour').click();
  await expect(page.locator('.pip-title')).toHaveText('Observer un pilote');
  await page.locator('.pip-back').click();
  await expect(page.locator('.pip-title')).toHaveText('Connecter Keplr');
  await page.locator('.pip-stop').click();
  await expect(dialog).not.toBeVisible();
});
