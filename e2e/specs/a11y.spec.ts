import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import {
  expect,
  idle,
  send,
  sheetsClosed,
  startChat,
  test,
  timeline,
} from '../harness/fixtures.js';

async function expectNoViolations(page: Page, include?: string): Promise<void> {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  const { violations } = await (include ? builder.include(include) : builder).analyze();
  expect(
    violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target.join(' ')) })),
  ).toEqual([]);
}

test('pairing screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await expectNoViolations(page);
});

for (const theme of ['light', 'dark'] as const) {
  test(`home, chat with tools and permissions, drawer and picker (${theme})`, async ({ app }) => {
    await app.getByRole('button', { name: 'Chats' }).click();
    await app.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark' }).check();
    await app.getByRole('button', { name: 'Close' }).click();
    await sheetsClosed(app);
    await expectNoViolations(app);

    await startChat(app);
    await send(app, 'tool-heavy');
    await expect(timeline(app).getByText('after one retry')).toBeVisible();
    await idle(app);
    await send(app, 'permission-storm');
    await expect(timeline(app).locator('.perm-pending')).toHaveCount(1);
    await expectNoViolations(app);

    await app.getByRole('button', { name: 'Chats' }).click();
    await expectNoViolations(app, 'dialog[open]');
    await app.getByRole('button', { name: 'Close' }).click();
    await sheetsClosed(app);

    await app.getByRole('button', { name: 'Add context' }).click();
    await app.getByLabel('Search files').fill('src');
    await expect(app.getByRole('button', { name: 'src/app.ts' })).toBeVisible();
    await expectNoViolations(app, 'dialog[open]');
    await app.getByRole('button', { name: 'Done' }).click();
    await sheetsClosed(app);

    await app.getByRole('button', { name: 'Chats' }).click();
    await app
      .getByRole('dialog', { name: 'Chats' })
      .getByRole('button', { name: 'Settings' })
      .click();
    await expect(app.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expectNoViolations(app, 'dialog[open]');
  });

  test(`wide layout with a docked chat list (${theme})`, async ({ app }) => {
    await app.setViewportSize({ width: 1280, height: 800 });
    await expect(app.getByRole('button', { name: 'Chats' })).toHaveCount(0);
    await app.getByRole('radio', { name: theme === 'light' ? 'Light' : 'Dark' }).check();
    await startChat(app);
    await send(app, 'slow-stream');
    await expect(timeline(app).getByText('the stream is complete.')).toBeVisible({
      timeout: 20_000,
    });
    await idle(app);
    await expect(timeline(app).locator('code.hljs').first()).toBeVisible();
    await expectNoViolations(app);
  });
}
