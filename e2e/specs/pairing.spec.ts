import { connection, expect, sheetsClosed, test } from '../harness/fixtures.js';

test('pairs from the QR fragment, clears it, and stays paired across reloads', async ({
  page,
  host,
}) => {
  await page.goto(`/#pair=${host.pairingCode()}`);
  await expect(page.getByLabel('Pairing code')).not.toHaveValue('');
  await expect(page).not.toHaveURL(/#pair=/);
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(connection(page)).toHaveText('Connected');
  await expect(page.getByRole('button', { name: 'Mock agent' })).toBeEnabled();

  await page.reload();
  await expect(connection(page)).toHaveText('Connected');
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toHaveCount(0);
});

test('a typed code works; a wrong or reused code is refused', async ({ page, host }) => {
  const code = host.pairingCode();
  await page.goto('/');
  await page.getByLabel('Pairing code').fill('WRONG234');
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();

  // Codes are case-insensitive and ignore separators.
  await page.getByLabel('Pairing code').fill(`${code.slice(0, 4).toLowerCase()}-${code.slice(4)}`);
  await page.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(connection(page)).toHaveText('Connected');

  const other = await page.context().browser()?.newContext();
  if (!other) throw new Error('no browser');
  const second = await other.newPage();
  await second.goto(`${host.url}/#pair=${code}`);
  await second.getByRole('button', { name: 'Pair', exact: true }).click();
  await expect(second.getByRole('alert')).toBeVisible();
  await other.close();
});

test('unpairing from Settings forgets the key and returns to pairing', async ({ app }) => {
  await app.getByRole('button', { name: 'Chats' }).click();
  await app
    .getByRole('dialog', { name: 'Chats' })
    .getByRole('button', { name: 'Settings' })
    .click();
  const settings = app.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByText('Connected')).toBeVisible();
  await settings.getByRole('button', { name: 'Unpair this device' }).click();
  await settings.getByRole('button', { name: 'Unpair now' }).click();
  await sheetsClosed(app);
  await expect(app.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await app.reload();
  await expect(app.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
});
