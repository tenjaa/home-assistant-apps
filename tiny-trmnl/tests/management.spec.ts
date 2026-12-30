import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { expect, test } from '@playwright/test';
import { Hono } from 'hono';
import {
  loadScreenConfigs,
  type ScreenConfig,
  writeScreenConfigs,
} from '../src/config.ts';
import { DeviceStore } from '../src/devices.ts';
import { HomeAssistantApi } from '../src/home-assistant.ts';
import { createHttpApps } from '../src/http.ts';
import { createManagementApp, customServerUrl } from '../src/management.ts';
import { PluginFactory } from '../src/plugins/plugin-factory.ts';

const initialScreen: ScreenConfig = {
  screenId: 'daily-calendar',
  pluginId: 'calendar',
  refresh: 3600,
  pluginConfig: { calendars: [] },
  screenSize: { width: 800, height: 480 },
};

let server: ReturnType<typeof serve>;
let baseURL: string;
let directory: string;
let screens: ScreenConfig[];
let calendarFailure: boolean;
let saveFailure: boolean;
let previewed: ScreenConfig | undefined;
let devices: DeviceStore;
let deviceBaseUrl: string;

test.beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'tiny-trmnl-management-'));
  const factory = new PluginFactory(new HomeAssistantApi('http://unused', ''));
  devices = new DeviceStore(join(directory, 'devices.json'));
  const services: Parameters<typeof createManagementApp>[0] = {
    screensPath: join(directory, 'screens.json'),
    get baseUrl() {
      return deviceBaseUrl;
    },
    getScreens: () => screens,
    validateScreen: (screen) => factory.validateScreenConfig(screen),
    saveScreens: async (next) => {
      if (saveFailure) throw new Error('Storage unavailable');
      writeScreenConfigs(join(directory, 'screens.json'), next);
      screens = next;
    },
    preview: async (screen) => {
      previewed = screen;
      return '<html><body><h1>Screen preview</h1><script>parent.compromised = true;</script></body></html>';
    },
    getCalendars: async () => {
      if (calendarFailure) throw new Error('Home Assistant unavailable');
      return [
        { entity_id: 'calendar.family', name: 'Family' },
        { entity_id: 'calendar.work', name: 'Work' },
      ];
    },
    devices,
  };
  const app = createManagementApp(services);
  const { ingressApp } = createHttpApps(
    services,
    {
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => screens,
      getImage: () => Buffer.from('image'),
    },
    () => '<h1>Screen</h1>',
  );
  const proxy = new Hono();
  proxy.all('/api/hassio_ingress/test-token/*', (c) => {
    const url = new URL(c.req.url);
    url.pathname = url.pathname.slice('/api/hassio_ingress/test-token'.length);
    return ingressApp.fetch(new Request(url, c.req.raw), {
      incoming: { socket: { remoteAddress: '172.30.32.2' } },
    });
  });
  proxy.route('/', app);
  server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve(
      { fetch: proxy.fetch, port: 0, hostname: '127.0.0.1' },
      (info) => {
        baseURL = `http://127.0.0.1:${info.port}/`;
        resolve(instance);
      },
    );
  });
});

test.beforeEach(() => {
  screens = [structuredClone(initialScreen)];
  calendarFailure = false;
  saveFailure = false;
  previewed = undefined;
  deviceBaseUrl = 'http://localhost:8080';
});

test.afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  rmSync(directory, { recursive: true });
});

test('manage multiple screens, preview drafts, persist and reload', async ({
  page,
}) => {
  await page.goto(baseURL);
  await expect(
    page.getByRole('button', { name: 'daily-calendar' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add screen', exact: true }).click();
  await expect(page.getByLabel('Content', { exact: true })).toHaveValue(
    'calendar',
  );
  await expect(
    page.locator('select[name="pluginId"] option[value="quote"]'),
  ).toHaveCount(0);
  await expect(
    page.locator('select[name="pluginId"] option[value="weather"]'),
  ).toHaveCount(0);
  await page.getByLabel('Screen ID', { exact: true }).fill('kitchen');
  await page.getByLabel('Content', { exact: true }).selectOption('calendar');
  await expect(page.getByText('2 calendars available')).toBeVisible();
  await page.getByRole('button', { name: 'Add calendar', exact: true }).click();
  await page
    .getByLabel('Calendar', { exact: true })
    .selectOption('calendar.family');
  await page.getByLabel('One-character label').fill('F');
  await page.getByRole('button', { name: 'Add calendar', exact: true }).click();
  await page
    .getByLabel('Calendar', { exact: true })
    .nth(1)
    .selectOption('calendar.work');
  await page.getByLabel('One-character label').nth(1).fill('W');
  await page.getByLabel('Width (pixels)').fill('1872');
  await page.getByLabel('Height (pixels)').fill('1404');
  await page.getByRole('button', { name: 'Update preview' }).click();
  await expect(
    page
      .frameLocator('#preview')
      .getByRole('heading', { name: 'Screen preview' }),
  ).toBeVisible();
  await expect(page.locator('#preview')).toHaveCSS('width', '1872px');
  await expect(page.locator('#preview')).toHaveCSS('height', '1404px');
  expect(screens).toEqual([initialScreen]);
  expect(previewed?.pluginConfig).toEqual({
    calendars: [
      { entity: 'calendar.family', label: 'F' },
      { entity: 'calendar.work', label: 'W' },
    ],
  });
  expect(await page.evaluate('window.compromised')).toBeUndefined();
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved');
  expect(screens).toHaveLength(2);
  expect(
    JSON.parse(readFileSync(join(directory, 'screens.json'), 'utf8')),
  ).toEqual(screens);
  await page.reload();
  await page.getByRole('button', { name: 'kitchen' }).click();
  await expect(page.getByLabel('Width (pixels)')).toHaveValue('1872');
  await expect(
    page.getByLabel('Calendar', { exact: true }).first(),
  ).toHaveValue('calendar.family');
  await expect(
    page.getByRole('link', { name: 'Display image' }),
  ).toHaveAttribute('href', 'api/image/kitchen');
});

test('assigns a matching screen to an enrolled device', async ({ page }) => {
  const enrolled = devices.setup(
    'AA:BB:CC:DD:EE:FF',
    new Headers({ Model: 'og', Width: '800', Height: '480' }),
  );
  devices.addLogs(enrolled, [
    {
      receivedAt: '2026-01-01T12:00:00.000Z',
      level: 'error',
      message: 'Image download failed',
    },
  ]);
  await page.goto(baseURL);
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await expect(
    page.getByRole('region', { name: 'Screen settings' }),
  ).toBeHidden();
  const device = page.locator('.device-row');
  await expect(device).toContainText('AA:BB:CC:DD:EE:FF');
  await device.getByRole('button', { name: 'Show device logs' }).click();
  await expect(device.getByLabel('Device logs')).toContainText(
    'Image download failed',
  );
  await device.getByLabel('Assigned screen').selectOption('daily-calendar');
  await device.getByLabel('Device refresh interval (seconds)').fill('600');
  await device.getByRole('button', { name: 'Save device' }).click();
  await expect(page.locator('#device-status')).toContainText('Device saved');
  await page.reload();
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  await expect(device.getByLabel('Assigned screen')).toHaveValue(
    'daily-calendar',
  );
  await expect(
    device.getByLabel('Device refresh interval (seconds)'),
  ).toHaveValue('600');
  page.on('dialog', (dialog) => dialog.accept());
  await device.getByRole('button', { name: 'Remove device' }).click();
  await expect(page.locator('.device-row')).toHaveCount(0);
});

test('only accepts configured device server origins', () => {
  for (const [input, expected] of [
    ['http://192.168.1.10:12345/', 'http://192.168.1.10:12345'],
    ['https://display.example', 'https://display.example'],
    ['http://[2001:db8::1]:8000', 'http://[2001:db8::1]:8000'],
    [undefined, null],
    ['not a URL', null],
    ['http://localhost:8080', null],
    ['http://foo.localhost.:8080', null],
    ['http://127.1:8080', null],
    ['http://[::1]:8080', null],
    ['http://[::ffff:127.0.0.1]:8080', null],
    ['http://0.0.0.0:8080', null],
    ['http://[::]:8080', null],
    ['http://example.test/api/hassio_ingress/token', null],
    ['http://example.test/api', null],
    ['http://example.test/?a=b', null],
    ['http://user:pass@example.test', null],
    ['ftp://example.test', null],
  ] as const) {
    expect(customServerUrl(input), String(input)).toBe(expected);
  }
});

test('shows only the configured custom server origin through ingress', async ({
  page,
}) => {
  deviceBaseUrl = 'http://192.168.1.10:12345/';
  await page.goto(`${baseURL}api/hassio_ingress/test-token/`);
  await page.getByRole('button', { name: 'Devices', exact: true }).click();
  const url = page.getByLabel('Custom server URL');
  await expect(url).toHaveValue('http://192.168.1.10:12345');
  await expect(url).toHaveAttribute('readonly', '');
  await expect(page.locator('#custom-server-url-status')).toContainText(
    'published Network port',
  );

  deviceBaseUrl = 'http://localhost:8080';
  await page.getByRole('button', { name: 'Refresh devices' }).click();
  await expect(url).toBeHidden();
  await expect(page.locator('#custom-server-url-status')).toContainText(
    'Set baseUrl',
  );

  deviceBaseUrl = 'http://192.168.1.10:4321';
  await page.getByRole('button', { name: 'Refresh devices' }).click();
  await expect(url).toHaveValue('http://192.168.1.10:4321');
  await page.route('**/api/config/devices', (route) => route.abort());
  await page.getByRole('button', { name: 'Refresh devices' }).click();
  await expect(url).toBeHidden();
  await expect(page.locator('#custom-server-url-status')).toContainText(
    'Refresh devices to retry',
  );
});

test('calendar discovery failure allows manual entry and retry', async ({
  page,
}) => {
  calendarFailure = true;
  await page.goto(baseURL);
  await page.getByLabel('Content', { exact: true }).selectOption('calendar');
  await expect(page.locator('#calendar-status')).toContainText(
    'Home Assistant unavailable',
  );
  await page.getByRole('button', { name: 'Add calendar', exact: true }).click();
  await page.getByLabel('Calendar', { exact: true }).selectOption('__manual');
  await page.getByLabel('Calendar entity ID').fill('calendar.manual');
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved');
  expect(screens[0]?.pluginConfig).toEqual({
    calendars: [{ entity: 'calendar.manual', label: 'A' }],
  });
  calendarFailure = false;
  await page.getByRole('button', { name: 'Reload calendars' }).click();
  await expect(page.locator('#calendar-status')).toContainText(
    '2 calendars available',
  );
  await expect(page.getByLabel('Calendar', { exact: true })).toHaveValue(
    'calendar.manual',
  );
});

test('calendar settings survive switching screens and failed saves remain editable', async ({
  page,
}) => {
  await page.goto(baseURL);
  await page.getByRole('button', { name: 'Add calendar', exact: true }).click();
  await page
    .getByLabel('Calendar', { exact: true })
    .selectOption('calendar.family');
  await page.getByRole('button', { name: 'Add screen', exact: true }).click();
  await page.getByRole('button', { name: 'daily-calendar' }).click();
  await expect(page.getByLabel('Calendar', { exact: true })).toHaveValue(
    'calendar.family',
  );
  saveFailure = true;
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText(
    'Could not save: Storage unavailable',
  );
  await expect(
    page.getByRole('button', { name: 'Save all changes' }),
  ).toBeEnabled();
  expect(screens).toEqual([initialScreen]);
  saveFailure = false;
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved');
  expect(screens[0]?.pluginConfig).toEqual({
    calendars: [{ entity: 'calendar.family', label: 'A' }],
  });
});

test('deleting the last screen persists an empty list', async ({ page }) => {
  await page.goto(baseURL);
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Delete screen' }).click();
  await expect(page.getByText('No screens yet.')).toBeVisible();
  expect(screens).toHaveLength(1);
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved');
  expect(screens).toEqual([]);
  await page.reload();
  await expect(page.getByText('No screens yet.')).toBeVisible();
});

test('configuration API validates plugin settings, duplicates and preview without mutation', async ({
  request,
}) => {
  for (const invalid of [
    [initialScreen, initialScreen],
    [{ ...initialScreen, pluginId: 'unknown' }],
    [{ ...initialScreen, pluginId: 'weather' }],
    [{ ...initialScreen, refresh: 0 }],
  ]) {
    const response = await request.post(`${baseURL}api/config/screens`, {
      data: invalid,
    });
    expect(response.status()).toBe(400);
  }
  const malformed = await request.post(`${baseURL}api/config/screens`, {
    data: '{',
    headers: { 'Content-Type': 'application/json' },
  });
  expect(malformed.status()).toBe(400);
  const preview = await request.post(`${baseURL}api/config/preview`, {
    data: initialScreen,
  });
  expect(preview.status()).toBe(200);
  expect(await preview.text()).toContain('Screen preview');
  expect(screens).toEqual([initialScreen]);
  const save = await request.post(`${baseURL}api/config/screens`, { data: [] });
  expect(save.ok()).toBe(true);
  const get = await request.get(`${baseURL}api/config/screens`);
  expect(await get.json()).toEqual({ screenConfigs: [], invalidScreens: {} });
  const crossOrigin = await request.post(`${baseURL}api/config/screens`, {
    data: [initialScreen],
    headers: { Origin: 'https://untrusted.example' },
  });
  expect(crossOrigin.status()).toBe(403);
  expect(screens).toEqual([]);
});

test('management works under an ingress prefix', async ({ page }) => {
  await page.goto(`${baseURL}api/hassio_ingress/test-token/`);
  await expect(page.locator('#status')).toContainText('All changes saved');
  await page.getByLabel('Screen ID', { exact: true }).fill('ingress-screen');
  await page.getByRole('button', { name: 'Update preview' }).click();
  await expect(
    page
      .frameLocator('#preview')
      .getByRole('heading', { name: 'Screen preview' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Save all changes' }).click();
  await expect(page.locator('#status')).toContainText('All screens saved');
  expect(screens[0]?.screenId).toBe('ingress-screen');
  await expect(
    page.getByRole('link', { name: 'Display image' }),
  ).toHaveAttribute('href', 'api/image/ingress-screen');
  const image = await page.request.get(
    `${baseURL}api/hassio_ingress/test-token/api/image/ingress-screen`,
  );
  expect(image.status()).toBe(200);
  expect(await image.body()).toEqual(Buffer.from('image'));
});

test('management is isolated from the public server and trusts only Supervisor', async () => {
  const { publicApp, ingressApp } = createHttpApps(
    {
      screensPath: '',
      getScreens: () => screens,
      validateScreen: () => {},
      saveScreens: async (next) => {
        screens = next;
      },
      preview: async () => '<h1>Preview</h1>',
      getCalendars: async () => [],
      devices,
    },
    {
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => screens,
      getImage: (id) =>
        id === 'daily-calendar' ? Buffer.from('image') : undefined,
    },
    (id) => (id === 'daily-calendar' ? '<h1>Screen</h1>' : undefined),
  );
  const callIngress = (path: string, address: string, init?: RequestInit) =>
    ingressApp.fetch(new Request(`http://homeassistant.local${path}`, init), {
      incoming: { socket: { remoteAddress: address } },
    });

  for (const path of [
    '/',
    '/ui/app.js',
    '/api/config/screens',
    '/api/config/devices',
  ]) {
    expect((await publicApp.request(path)).status).toBe(404);
    expect(
      (
        await callIngress(path, '127.0.0.1', {
          headers: {
            'X-Forwarded-For': '172.30.32.2',
            'X-Remote-User-Id': 'admin',
          },
        })
      ).status,
    ).toBe(403);
  }
  expect((await ingressApp.request('/')).status).toBe(403);
  expect((await callIngress('/', '172.30.32.2')).status).toBe(200);
  expect(
    (await callIngress('/api/config/screens', '::ffff:172.30.32.2')).status,
  ).toBe(200);
  expect((await publicApp.request('/api/setup')).status).toBe(400);
  for (const path of [
    '/api/image/daily-calendar',
    '/api/html/daily-calendar',
  ]) {
    expect((await publicApp.request(path)).status).toBe(200);
    expect((await callIngress(path, '172.30.32.2')).status).toBe(200);
  }

  const post = (origin: string, contentType = 'application/json') =>
    callIngress('/api/config/screens', '172.30.32.2', {
      method: 'POST',
      headers: {
        host: 'homeassistant.local',
        origin,
        'content-type': contentType,
      },
      body: '[]',
    });
  expect((await post('https://homeassistant.local')).status).toBe(200);
  expect((await post('https://untrusted.example')).status).toBe(403);
  expect((await post('https://homeassistant.local', 'text/plain')).status).toBe(
    415,
  );

  const server = serve({
    fetch: ingressApp.fetch,
    port: 0,
    hostname: '127.0.0.1',
  });
  try {
    if (!server.listening)
      await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No TCP port');
    const response = await fetch(`http://127.0.0.1:${address.port}/`, {
      headers: { 'X-Forwarded-For': '172.30.32.2' },
    });
    expect(response.status).toBe(403);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test('default configuration contains only supported screens', () => {
  const defaults = loadScreenConfigs(join(directory, 'default-screens.json'));
  const factory = new PluginFactory(new HomeAssistantApi('http://unused', ''));
  expect(defaults.length).toBeGreaterThan(0);
  for (const screen of defaults) {
    expect(() => factory.validateScreenConfig(screen)).not.toThrow();
  }
});

test('Home Assistant calendar discovery sends authorization and reports upstream errors', async () => {
  const app = new Hono();
  let failure = false;
  app.get('/api/calendars', (c) => {
    expect(c.req.header('authorization')).toBe('Bearer test-token');
    if (failure) return c.text('Unauthorized', 401);
    return c.json([{ entity_id: 'calendar.family', name: 'Family' }]);
  });
  const haServer = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  try {
    if (!haServer.listening)
      await new Promise<void>((resolve) => haServer.once('listening', resolve));
    const address = haServer.address();
    if (!address || typeof address === 'string')
      throw new Error('Expected TCP listener');
    const api = new HomeAssistantApi(
      `http://127.0.0.1:${address.port}`,
      'test-token',
    );
    expect(await api.fetchCalendars()).toEqual([
      { entity_id: 'calendar.family', name: 'Family' },
    ]);
    failure = true;
    await expect(api.fetchCalendars()).rejects.toThrow('401');
  } finally {
    await new Promise<void>((resolve, reject) =>
      haServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
