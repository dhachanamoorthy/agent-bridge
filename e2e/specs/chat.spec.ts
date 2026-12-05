import {
  agentMessages,
  expect,
  idle,
  send,
  sheetsClosed,
  startChat,
  test,
  timeline,
} from '../harness/fixtures.js';

test('streams an answer and echoes the prompt', async ({ app }) => {
  await startChat(app);
  await send(app, 'hello there');
  await expect(timeline(app).locator('.msg-user')).toHaveText('You:hello there');
  await expect(agentMessages(app)).toContainText(
    'Hello from the mock agent! You said: "hello there".',
  );
  await idle(app);
  // The draft is cleared once the host accepted the prompt.
  await expect(app.getByPlaceholder('Ask the agent…')).toHaveValue('');
});

test('renders streamed markdown with a copyable code block', async ({ app }) => {
  await startChat(app);
  await send(app, 'slow-stream');
  await expect(app.getByRole('button', { name: 'Stop' })).toBeVisible();
  const answer = agentMessages(app);
  await expect(answer.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await expect(answer.locator('pre code')).toContainText('export function add');
  await expect(answer).toContainText('the stream is complete.', { timeout: 20_000 });
  await idle(app);
  await expect(answer.locator('ol > li')).toHaveCount(3);
  await expect(answer.getByRole('button', { name: /copy/i })).toBeVisible();
  // Highlighted once the message is complete (highlight.js loads on first use).
  await expect(answer.locator('pre code.hljs .hljs-keyword').first()).toHaveText('export');
  await expect(answer.locator('pre code')).toContainText('return a + b;');
});

test('shows tool calls, including a failed one', async ({ app }) => {
  await startChat(app);
  await send(app, 'tool-heavy');
  await expect(agentMessages(app).last()).toContainText('after one retry', { timeout: 15_000 });
  await idle(app);
  const tools = timeline(app).locator('.card-tool');
  await expect(tools).toHaveCount(4);
  await expect(timeline(app).locator('.tool-failed')).toHaveCount(1);
  await expect(timeline(app).locator('.tool-done')).toHaveCount(3);
  await tools.first().locator('summary').click();
  await expect(tools.first()).toContainText('src/app.ts');
  // Input shaped like a file path renders as a file tag, not raw JSON.
  await expect(tools.first().locator('.tag-file')).toHaveText('src/app.ts');
});

test('permission requests wait for an answer and never auto-approve', async ({ app }) => {
  await startChat(app);
  await send(app, 'permission-storm');
  for (let i = 0; i < 5; i++) {
    const card = timeline(app).locator('.perm-pending');
    await expect(card).toHaveCount(1);
    // Waiting does not move the agent on.
    await app.waitForTimeout(i === 0 ? 500 : 0);
    await expect(timeline(app).locator('.card-permission')).toHaveCount(i + 1);
    const choice = i % 2 === 0 ? /allow/i : /deny/i;
    await card.getByRole('button', { name: choice }).first().click();
    await expect(timeline(app).locator('.card-permission').nth(i)).toContainText('You chose');
  }
  await expect(agentMessages(app).last()).toContainText('All commands handled.');
  await idle(app);
  await expect(timeline(app).locator('.card-tool')).toHaveCount(3);
});

test('Stop interrupts a hung tool', async ({ app }) => {
  await startChat(app);
  await send(app, 'hang');
  await expect(timeline(app).locator('.tool-running')).toHaveCount(1);
  await app.getByRole('button', { name: 'Stop' }).click();
  await idle(app);
  await expect(timeline(app).locator('.tool-running')).toHaveCount(0);
  await expect(app.getByRole('button', { name: 'Send' })).toBeVisible();
});

test('a failed turn keeps the session usable; a crash ends it', async ({ app }) => {
  await startChat(app);
  await send(app, 'error');
  await expect(app.getByText('Rate limited (mock)')).toBeVisible();
  await idle(app);
  await send(app, 'hello again');
  await expect(agentMessages(app).last()).toContainText('You said: "hello again"');
  await idle(app);

  await send(app, 'crash');
  await expect(app.getByRole('main').getByText(/Session ended/)).toBeVisible();
  await expect(app.getByRole('button', { name: 'Send' })).toBeDisabled();
});

test('attaches context by reference via the picker', async ({ app }) => {
  await startChat(app);
  await app.getByRole('button', { name: 'Add context' }).click();
  const picker = app.getByRole('dialog', { name: 'Add context' });
  await picker.getByLabel('Search files').fill('app');
  await picker.getByRole('button', { name: 'src/app.ts' }).click();
  await picker.getByLabel('Search files').fill('util.ts:2-3');
  await picker.getByRole('button', { name: 'src/util.ts:2-3' }).click();
  await picker.getByRole('button', { name: 'Done' }).click();
  await sheetsClosed(app);
  const chips = app.getByRole('list', { name: 'Attached context' });
  await expect(chips.getByRole('listitem')).toHaveCount(2);

  await send(app, 'hello with files');
  await expect(agentMessages(app)).toContainText('Context: src/app.ts, src/util.ts.');
  await expect(chips).toHaveCount(0);

  // Recent paths are offered next time.
  await app.getByRole('button', { name: 'Add context' }).click();
  await expect(picker.getByText('Recent')).toBeVisible();
  await expect(picker.getByRole('button', { name: 'src/app.ts' })).toBeVisible();
});

test('the drawer lists, renames and removes chats', async ({ app }) => {
  await startChat(app);
  await send(app, 'hello one');
  await expect(agentMessages(app)).toContainText('You said: "hello one"');
  await idle(app);
  await app.getByRole('button', { name: 'Chats' }).click();
  const drawer = app.getByRole('dialog', { name: 'Chats' });
  await drawer.getByRole('button', { name: /^Rename/ }).click();
  await drawer.getByLabel('Chat name').fill('My chat');
  await drawer.getByRole('button', { name: 'Save' }).click();
  await expect(drawer.getByText('My chat')).toBeVisible();

  await drawer.getByRole('button', { name: 'New chat' }).click();
  await expect(app.getByRole('heading', { name: 'New chat' })).toBeVisible();
  await expect(app.getByText('My chat')).toBeVisible();

  // History is rebuilt from the host (sync from 0) after a reload; the phone never stores it.
  await app.reload();
  await app
    .getByRole('button', { name: /My chat/ })
    .first()
    .click();
  await expect(agentMessages(app)).toContainText('You said: "hello one"');

  await app.getByRole('button', { name: 'Chats' }).click();
  await drawer.getByRole('button', { name: 'Remove My chat from this device' }).click();
  await expect(drawer.getByText('No chats on this device yet.')).toBeVisible();
});

test('the theme choice applies and persists', async ({ app }) => {
  await app.getByRole('button', { name: 'Chats' }).click();
  await app.getByRole('radio', { name: 'Dark' }).check();
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'dark');
  await app.reload();
  await expect(app.locator('html')).toHaveAttribute('data-theme', 'dark');
});
