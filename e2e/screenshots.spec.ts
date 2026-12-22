import { expect, test } from '@playwright/test';
import { seedDemo } from '../src/demo.ts';
import { PASSWORD, serve } from './server.ts';

test('screenshots of the demo @screenshots', async ({ page }) => {
  const { db, stop } = await serve();
  await seedDemo(db, new Date(), PASSWORD);
  const shot = (name: string, fullPage = false) =>
    page.screenshot({ path: `docs/screenshots/${name}.png`, fullPage });
  const caseOf = (name: string) =>
    (db.prepare('SELECT ref FROM cases WHERE requester = ?').get(name) as { ref: string }).ref;

  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/');
  await page.getByRole('radio', { name: /GDPR/ }).check();
  await page.getByLabel('What would you like us to do?').selectOption('Delete my data');
  await shot('public-form', true);

  await page.goto('/login');
  await page.getByLabel('User name').fill('morgan');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Register' })).toBeVisible();
  await shot('register');
  await page.goto(`/cases/${caseOf('Tobias Renn')}`);
  await shot('case', true);
  await page.goto('/audit');
  await shot('audit');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/cases');
  await shot('mobile-register');
  await page.goto(`/cases/${caseOf('Dale Whitcomb')}`);
  await shot('mobile-case');
  stop();
});
