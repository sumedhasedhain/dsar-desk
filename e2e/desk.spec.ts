import { AxeBuilder } from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedDemo } from '../src/demo.ts';
import { PASSWORD, serve, SETUP_CODE } from './server.ts';

let stop = () => {};
test.afterEach(() => stop());

/** WCAG 2.0 to 2.2, levels A and AA, with every fold opened. */
async function accessible(page: Page) {
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const found = violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`);
  expect(found, page.url()).toEqual([]);
}

async function signIn(page: Page, name: string) {
  await page.goto('/login');
  await page.getByLabel('User name').fill(name);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Register' })).toBeVisible();
}

test('from first-run setup and public intake to a closed, exported and verified case', async ({
  page,
}) => {
  ({ stop } = await serve());

  await test.step('set up the desk', async () => {
    await page.goto('/');
    await accessible(page);
    await page.getByLabel('Setup code').fill('wrong');
    await page.getByLabel('Organisation').fill('Fernbank Cycles');
    await page.getByLabel('Your user name').fill('morgan');
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create admin' }).click();
    await expect(page.getByRole('alert')).toContainText('setup code is wrong');
    await page.getByLabel('Setup code').fill(SETUP_CODE);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create admin' }).click();
    await accessible(page);
    await signIn(page, 'morgan');
  });

  await test.step('list a system and add a handler', async () => {
    await page.getByRole('link', { name: 'Systems' }).click();
    const add = page.getByRole('region', { name: 'Add a system' });
    await add.getByLabel('System', { exact: true }).fill('Web shop');
    await add.getByLabel('Contact person or team').fill('Shop team');
    await add.getByLabel('What to do for a request').fill('Search by email.');
    await add.getByRole('button').click();
    await expect(page.getByRole('status')).toHaveText('Saved.');
    await page.getByRole('link', { name: 'People' }).click();
    const person = page.getByRole('region', { name: 'Add a person' });
    await person.getByLabel('User name').fill('ash');
    await person.getByLabel('Password').fill(PASSWORD);
    await person.getByRole('button').click();
    await expect(page.getByText('handler', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out' }).click();
  });

  let ref = '';
  await test.step('someone asks for deletion', async () => {
    await page.goto('/');
    await page.getByRole('radio', { name: /GDPR/ }).check();
    await page.getByLabel('What would you like us to do?').selectOption('Delete my data');
    await page.getByLabel('Your name').fill('Imogen Vale');
    await page.getByLabel('Email address').fill('imogen@example.org');
    await page.getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByRole('heading', { name: 'We have your request' })).toBeVisible();
    ref = (await page.locator('.refbox').textContent())!;
    await accessible(page);
  });

  await test.step('the handler works the case', async () => {
    await signIn(page, 'ash');
    await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);
    await page.getByRole('link', { name: ref }).click();
    await page.getByLabel('Person').selectOption('ash');
    await page.getByRole('button', { name: 'Assign' }).click();
    await page
      .getByLabel('How was the identity confirmed?')
      .selectOption('Details matched to our records');
    await page.getByRole('button', { name: 'Start work' }).click();

    await page.getByLabel('Outcome').selectOption('Fulfilled');
    await page.getByRole('button', { name: 'Close case' }).click();
    await expect(page.getByRole('alert')).toContainText('1 of 1 systems are still to do');
    await page.getByRole('link', { name: 'Go back' }).click();

    const task = page.getByRole('form', { name: 'Web shop' });
    await task.getByLabel('Status').selectOption('Done');
    await task.getByLabel('What was done').fill('Account deleted.');
    await task.getByRole('button').click();
    await page.getByLabel('Add a note').fill('Invoice kept.');
    await page.getByRole('button', { name: 'Add note' }).click();
    await page.getByLabel('Write a message from a template').selectOption('Request completed');
    await page.getByRole('button', { name: 'Write' }).click();
    await expect(page.getByLabel('Message', { exact: true })).toHaveValue(/Dear Imogen Vale/);
    await expect(page.getByLabel('What this message is')).toHaveValue('answer');
    await accessible(page);
    await page.getByRole('button', { name: 'Record as sent' }).click();
    await page.getByLabel('Outcome').selectOption('Fulfilled');
    await page.getByRole('button', { name: 'Close case' }).click();
    await expect(page.getByRole('status')).toHaveText('Case closed.');
    await expect(page.getByText('Answer sent in time')).toBeVisible();
    await accessible(page);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download ZIP' }).click();
    expect((await download).suggestedFilename()).toBe(`${ref}.zip`);
    await page.getByRole('button', { name: 'Sign out' }).click();
  });

  await test.step('the admin verifies the log', async () => {
    await signIn(page, 'morgan');
    await page.getByRole('link', { name: 'Audit log' }).click();
    await expect(page.getByText('The chain is intact.')).toBeVisible();
    await expect(page.getByRole('cell', { name: ref }).first()).toBeVisible();
  });
});

test('every staff page is accessible and fits a 390 px screen', async ({ page }) => {
  const { db, stop: end } = await serve();
  stop = end;
  await seedDemo(db, new Date(), PASSWORD);
  const refs = db.prepare('SELECT ref FROM cases').all() as { ref: string }[];
  await signIn(page, 'morgan');
  const paths = [
    '/',
    '/cases',
    '/cases?show=closed',
    '/cases/new',
    ...refs.map((r) => `/cases/${r.ref}`),
    '/systems',
    '/templates',
    '/users',
    '/retention',
    '/audit',
    '/settings',
    '/account',
    '/nothing-here',
  ];
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of paths) {
      await page.goto(path);
      await accessible(page);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow, `${path} at ${width}`).toBe(0);
      // A number used as a condition would print a lone 0.
      expect(await page.locator('main').innerText(), path).not.toMatch(
        /^(0|false|null|undefined)$/m,
      );
    }
  }
});

test('the public form can be completed with the keyboard alone', async ({ page }) => {
  const { db, stop: end } = await serve();
  stop = end;
  await seedDemo(db, new Date(), PASSWORD);
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('radio', { name: /CCPA/ })).toBeChecked();
  await page.keyboard.press('Tab');
  await page.keyboard.type('Get');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Dale Whitcomb');
  await page.keyboard.press('Tab');
  await page.keyboard.type('dale@example.org');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'We have your request' })).toBeVisible();
});
