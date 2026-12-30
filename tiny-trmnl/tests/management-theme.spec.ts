import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { expect, test } from '@playwright/test';

let server: Server;
let baseURL: string;

test.beforeAll(async () => {
  const files: Record<string, [string, string]> = {
    '/': ['web/index.html', 'text/html'],
    '/ui/style.css': ['web/style.css', 'text/css'],
    '/ui/app.js': ['web/app.js', 'text/javascript'],
  };
  server = createServer((request, response) => {
    const path = request.url || '/';
    const file = files[path];
    if (file) {
      response.writeHead(200, { 'Content-Type': file[1] });
      response.end(readFileSync(file[0]));
    } else if (path === '/embed') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(
        '<!doctype html><iframe style="color-scheme: dark" src="/" title="Management"></iframe>',
      );
    } else if (path === '/api/config/preview') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end(
        '<style>body{background:white;color:black}@media(prefers-color-scheme:dark){body{background:black;color:white}}</style><body>Display preview</body>',
      );
    } else {
      const body = path.endsWith('/screens')
        ? {
            screenConfigs: [
              {
                screenId: 'calendar',
                pluginId: 'calendar',
                refresh: 3600,
                screenSize: { width: 800, height: 480 },
                pluginConfig: { calendars: [] },
              },
            ],
          }
        : path.endsWith('/calendars')
          ? { calendars: [] }
          : { devices: [] };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  baseURL = `http://127.0.0.1:${address.port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
});

test('automatic and explicit themes update and persist', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(baseURL);
  const root = page.locator('html');
  const theme = page.getByLabel('Appearance');
  await expect(theme).toHaveValue('auto');
  await expect(root).toHaveCSS('background-color', 'rgb(243, 243, 243)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(root).toHaveCSS('background-color', 'rgb(20, 20, 20)');
  await theme.selectOption('light');
  await expect(root).toHaveCSS('background-color', 'rgb(243, 243, 243)');
  await page.reload();
  await expect(theme).toHaveValue('light');
  await theme.selectOption('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(root).toHaveCSS('background-color', 'rgb(20, 20, 20)');
  await page.reload();
  await expect(theme).toHaveValue('dark');
  await theme.selectOption('auto');
  await expect(root).toHaveCSS('background-color', 'rgb(243, 243, 243)');
});

test('automatic theme can follow an embedding color scheme', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(`${baseURL}/embed`);
  const frame = page.frameLocator('iframe[title="Management"]');
  await expect(frame.getByLabel('Appearance')).toHaveValue('auto');
  await expect(frame.locator('html')).toHaveCSS(
    'background-color',
    'rgb(20, 20, 20)',
  );
});

test('appearance remains usable when storage is unavailable', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('Storage unavailable');
      },
    });
  });
  await page.goto(baseURL);
  const theme = page.getByLabel('Appearance');
  await expect(theme).toHaveValue('auto');
  await theme.selectOption('dark');
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(20, 20, 20)',
  );
  await expect(
    page.getByRole('region', { name: 'Screen settings' }),
  ).toBeVisible();
});

test('dark management theme does not change the display preview scheme', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(baseURL);
  await page.getByRole('button', { name: 'Update preview' }).click();
  await expect(page.frameLocator('#preview').locator('body')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  );
  await expect(page.locator('#preview')).toHaveAttribute('sandbox', '');
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`${colorScheme} layout stays usable on mobile`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.emulateMedia({ colorScheme });
    await page.goto(baseURL);
    await expect(
      page.getByRole('region', { name: 'Screen settings' }),
    ).toBeVisible();
    await expect(page.locator('.panel').first()).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(32, 32, 32)',
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.getByRole('button', { name: 'Devices', exact: true }).click();
    await expect(page.getByText('No devices connected yet.')).toBeVisible();
  });
}
