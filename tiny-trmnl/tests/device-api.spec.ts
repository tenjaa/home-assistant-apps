import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { expect, test } from '@playwright/test';
import { Hono } from 'hono';
import { Liquid } from 'liquidjs';
import type { ScreenConfig } from '../src/config.ts';
import { createDeviceApi } from '../src/device-api.ts';
import { DeviceStore } from '../src/devices.ts';
import { HomeAssistantApi } from '../src/home-assistant.ts';
import { createHttpApps } from '../src/http.ts';
import { createManagementApp } from '../src/management.ts';
import { Orchestrator } from '../src/orchestrator.ts';
import { PluginFactory } from '../src/plugins/plugin-factory.ts';
import { requestLogger } from '../src/request-logger.ts';

test('HTTP request logs include timestamps', async () => {
  const lines: string[] = [];
  const app = new Hono();
  app.use(requestLogger((...args: unknown[]) => lines.push(args.join(' '))));
  app.get('/test', (c) => c.text('ok'));
  await app.request('/test');
  expect(lines).toHaveLength(2);
  for (const line of lines)
    expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /);
});

test('nighttime extends device sleep without stopping content or changing firmware fields', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-nighttime-'));
  try {
    const devices = new DeviceStore(join(dir, 'devices.json'));
    const screen: ScreenConfig = {
      screenId: 'calendar',
      refresh: 3600,
      pluginId: 'calendar',
      pluginConfig: {},
      screenSize: { width: 800, height: 480 },
    };
    let image = Buffer.from('daytime');
    let sleep: number | undefined;
    let checks = 0;
    const app = createDeviceApi({
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => [screen],
      getImage: () => image,
      getNighttimeSleepSeconds: async () => {
        checks++;
        return sleep;
      },
    });
    const headers = {
      ID: '12:34:56:78:90:ab',
      'Access-Token': 'existing-token',
      Model: 'og',
      Width: '800',
      Height: '480',
    };
    await app.request('/api/display', { headers });
    devices.configure('12:34:56:78:90:AB', 'calendar', 900);
    const display = async () =>
      (await app.request('/api/display', { headers })).json();
    const daytime = await display();
    expect(daytime).toMatchObject({
      status: 0,
      refresh_rate: 900,
      update_firmware: false,
      reset_firmware: false,
      special_function: 'none',
    });
    sleep = 15000;
    image = Buffer.from('nighttime update');
    const nighttime = await display();
    expect(nighttime).toMatchObject({
      status: 0,
      refresh_rate: 15000,
      update_firmware: false,
      reset_firmware: false,
      special_function: 'none',
    });
    expect(nighttime.filename).not.toBe(daytime.filename);
    expect(
      Buffer.from(
        await (
          await app.request(nighttime.image_url, { headers })
        ).arrayBuffer(),
      ),
    ).toEqual(image);
    for (const [remaining, expected] of [
      [901, 901],
      [900, 900],
      [899, 900],
      [1, 900],
    ]) {
      sleep = remaining;
      expect((await display()).refresh_rate).toBe(expected);
    }
    sleep = 15000;
    const checksBeforeUnauthorized = checks;
    expect(
      (
        await app.request('/api/display', {
          headers: { ...headers, 'Access-Token': 'wrong' },
        })
      ).status,
    ).toBe(401);
    expect(checks).toBe(checksBeforeUnauthorized);
    devices.configure('12:34:56:78:90:AB', null, 900);
    expect(await display()).toMatchObject({
      status: 202,
      refresh_rate: 900,
    });
    sleep = undefined;
    expect(await display()).toMatchObject({ status: 202, refresh_rate: 900 });
    devices.configure('12:34:56:78:90:AB', 'calendar', 900);
    expect(await display()).toMatchObject({ status: 0, refresh_rate: 900 });
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('enrolls devices that already have a token and preserves revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-existing-device-'));
  try {
    const path = join(dir, 'devices.json');
    let devices = new DeviceStore(path);
    const createApp = () =>
      createDeviceApi({
        devices,
        baseUrl: 'http://example.test',
        getScreens: () => [],
        getImage: () => undefined,
      });
    let app = createApp();
    const headers = {
      ID: '12:34:56:78:90:ab',
      'Access-Token': 'existing-device-token',
      Model: 'og',
      Width: '800',
      Height: '480',
    };
    expect(
      (await app.request('/api/display', { headers: { ID: headers.ID } }))
        .status,
    ).toBe(401);
    expect(
      (
        await app.request('/api/display', {
          headers: { ...headers, ID: 'invalid' },
        })
      ).status,
    ).toBe(401);
    expect(
      (await (await app.request('/api/display', { headers })).json()).status,
    ).toBe(202);
    expect(devices.list()).toHaveLength(1);
    expect(devices.list()[0]?.width).toBe(800);
    expect(devices.list()[0]).not.toHaveProperty('token');
    devices = new DeviceStore(path);
    app = createApp();
    expect(
      (await (await app.request('/api/display', { headers })).json()).status,
    ).toBe(202);
    expect(
      (
        await app.request('/api/display', {
          headers: { ...headers, 'Access-Token': 'different-token' },
        })
      ).status,
    ).toBe(401);
    devices.remove('12:34:56:78:90:AB');
    devices = new DeviceStore(path);
    app = createApp();
    expect((await app.request('/api/display', { headers })).status).toBe(401);
    const setup = await (await app.request('/api/setup', { headers })).json();
    expect(setup.api_key).not.toBe(headers['Access-Token']);
    expect(
      (
        await app.request('/api/display', {
          headers: { ...headers, 'Access-Token': setup.api_key },
        })
      ).status,
    ).toBe(200);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('enrolls and persists devices, assigns matching screens, and serves authenticated images', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-devices-'));
  try {
    const path = join(dir, 'devices.json');
    let devices = new DeviceStore(path);
    const screen: ScreenConfig = {
      screenId: 'calendar',
      refresh: 3600,
      pluginId: 'calendar',
      pluginConfig: {},
      screenSize: { width: 800, height: 480 },
    };
    let image = Buffer.from('first image');
    const app = new Hono();
    app.route(
      '/',
      createDeviceApi({
        devices,
        baseUrl: 'http://example.test:8080',
        getScreens: () => [screen],
        getImage: () => image,
      }),
    );
    app.route(
      '/',
      createManagementApp({
        devices,
        screensPath: '',
        getScreens: () => [screen],
        validateScreen: () => {},
        saveScreens: async () => {},
        preview: async () => '',
        getCalendars: async () => [],
      }),
    );
    const headers = {
      ID: 'aa:bb:cc:dd:ee:ff',
      Model: 'og',
      Width: '800',
      Height: '480',
      'FW-Version': '1.8.16',
    };
    expect((await app.request('/api/setup')).status).toBe(400);
    const setup = await (await app.request('/api/setup', { headers })).json();
    expect(setup.status).toBe(200);
    expect(setup.is_paired).toBe(true);
    expect(setup.api_key).toBeTruthy();
    const auth = { ...headers, 'Access-Token': setup.api_key };
    expect((await app.request('/api/display', { headers })).status).toBe(401);
    expect(
      (await (await app.request('/api/display', { headers: auth })).json())
        .status,
    ).toBe(202);
    devices = new DeviceStore(path);
    expect(
      devices.authenticate('AA:BB:CC:DD:EE:FF', setup.api_key),
    ).toBeTruthy();
    const list = await (await app.request('/api/config/devices')).json();
    expect(list.devices[0].token).toBeUndefined();
    const save = (screenId: string | null, refresh = 900) =>
      app.request('/api/config/devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: headers.ID, screenId, refresh }),
      });
    expect((await save('missing')).status).toBe(400);
    expect((await save('calendar', 1)).status).toBe(400);
    expect((await save('calendar', 600)).status).toBe(200);
    const first = await (
      await app.request('/api/display', { headers: auth })
    ).json();
    expect(first.status).toBe(0);
    expect(first.refresh_rate).toBe(600);
    expect(first.filename).toMatch(/^screen-[a-f0-9]{6}-\d{10}$/);
    const imagePath = new URL(first.image_url).pathname;
    expect((await app.request(imagePath)).status).toBe(401);
    const response = await app.request(imagePath, { headers: auth });
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('content-length')).toBe(String(image.length));
    expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
    expect(
      (await (await app.request('/api/display', { headers: auth })).json())
        .filename,
    ).toBe(first.filename);
    image = Buffer.from('updated image');
    expect(
      (await (await app.request('/api/display', { headers: auth })).json())
        .filename,
    ).not.toBe(first.filename);
    expect(
      (await app.request('/api/log', { method: 'POST', headers: auth })).status,
    ).toBe(400);
    expect(
      (
        await app.request('/api/log', {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            logs: [
              {
                message: 'Image download failed',
                level: 'error',
                created_at: 1700000000,
                source_path: 'display.cpp',
                source_line: 42,
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);
    const logs = await (
      await app.request(
        `/api/config/devices/${encodeURIComponent(headers.ID)}/logs`,
      )
    ).json();
    expect(logs.logs).toMatchObject([
      {
        message: 'Image download failed',
        level: 'error',
        deviceTime: 1700000000,
        source: 'display.cpp:42',
      },
    ]);
    expect(new DeviceStore(path).get('AA:BB:CC:DD:EE:FF')?.logs).toHaveLength(
      1,
    );
    expect(
      (
        await app.request('/api/config/remove-device', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: headers.ID }),
        })
      ).status,
    ).toBe(200);
    expect((await app.request('/api/display', { headers: auth })).status).toBe(
      401,
    );
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('uses the device request origin for loopback image URLs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-device-url-'));
  try {
    const devices = new DeviceStore(join(dir, 'devices.json'));
    const screen: ScreenConfig = {
      screenId: 'calendar',
      refresh: 3600,
      pluginId: 'calendar',
      pluginConfig: {},
      screenSize: { width: 800, height: 480 },
    };
    const app = createDeviceApi({
      devices,
      baseUrl: 'http://localhost:8083',
      getScreens: () => [screen],
      getImage: () => Buffer.from('image'),
    });
    const headers = {
      ID: '12:34:56:78:90:ab',
      'Access-Token': 'existing-token',
      Model: 'og',
      Width: '800',
      Height: '480',
    };
    await app.request('http://device-server.local:8083/api/display', {
      headers,
    });
    devices.configure('12:34:56:78:90:AB', 'calendar', 900);
    const response = await app.request(
      'http://device-server.local:8083/api/display',
      { headers },
    );
    const body = await response.json();
    expect(body.status).toBe(0);
    expect(new URL(body.image_url).origin).toBe(
      'http://device-server.local:8083',
    );
    expect((await app.request(body.image_url, { headers })).status).toBe(200);
    const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
      const instance = serve(
        { fetch: app.fetch, hostname: '127.0.0.1', port: 0 },
        () => resolve(instance),
      );
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No port');
      const realBody = await new Promise<{ image_url: string }>(
        (resolve, reject) => {
          const req = request(
            {
              hostname: '127.0.0.1',
              port: address.port,
              path: '/api/display',
              headers: { ...headers, Host: 'device-server.local:8083' },
            },
            (res) => {
              const chunks: Buffer[] = [];
              res.on('data', (chunk: Buffer) => chunks.push(chunk));
              res.on('end', () =>
                resolve(JSON.parse(Buffer.concat(chunks).toString())),
              );
              res.on('error', reject);
            },
          );
          req.on('error', reject);
          req.end();
        },
      );
      expect(new URL(realBody.image_url).origin).toBe(
        'http://device-server.local:8083',
      );
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('bounds and authenticates stored device logs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-device-logs-'));
  try {
    const path = join(dir, 'devices.json');
    const devices = new DeviceStore(path);
    const app = createDeviceApi({
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => [],
      getImage: () => undefined,
    });
    const headers = {
      ID: '12:34:56:78:90:ab',
      'Access-Token': 'token',
      'Content-Type': 'application/json',
    };
    await app.request('/api/display', { headers });
    const body = JSON.stringify({
      logs: Array.from({ length: 105 }, (_, index) => ({
        message: `entry ${index}`,
      })),
    });
    expect(
      (
        await app.request('/api/log', {
          method: 'POST',
          headers: { ...headers, 'Access-Token': 'wrong' },
          body,
        })
      ).status,
    ).toBe(401);
    expect(
      (await app.request('/api/log', { method: 'POST', headers, body })).status,
    ).toBe(200);
    const saved = new DeviceStore(path).get('12:34:56:78:90:AB')?.logs;
    expect(saved).toHaveLength(100);
    expect(saved?.[0]?.message).toBe('entry 5');
    expect(
      (
        await app.request('/api/log', {
          method: 'POST',
          headers,
          body: JSON.stringify({ logs: [{ message: 'x'.repeat(70000) }] }),
        })
      ).status,
    ).toBe(413);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('serves generated images to devices, Alias plugins, and ingress', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-device-images-'));
  const liquid = new Liquid();
  liquid.renderFile = async () => '<html><body>Device screen</body></html>';
  const factory = new PluginFactory(new HomeAssistantApi('http://unused', ''));
  factory.createScreen = (config) => ({
    screenId: config.screenId,
    pluginId: config.pluginId,
    getData: async () => ({}),
  });
  const orchestrator = new Orchestrator(liquid, factory);
  const devices = new DeviceStore(join(dir, 'devices.json'));
  const screens: ScreenConfig[] = [];
  const { publicApp, ingressApp } = createHttpApps(
    {
      devices,
      screensPath: '',
      getScreens: () => screens,
      validateScreen: () => {},
      saveScreens: async () => {},
      preview: async () => '',
      getCalendars: async () => [],
    },
    {
      devices,
      baseUrl: 'http://localhost:8080',
      getScreens: () => screens,
      getImage: (id) => orchestrator.getScreen(id)?.image,
    },
    (id) => orchestrator.getScreen(id)?.html,
  );
  const server = await new Promise<ReturnType<typeof serve>>((resolve) => {
    const instance = serve(
      { fetch: publicApp.fetch, hostname: '127.0.0.1', port: 0 },
      () => resolve(instance),
    );
  });
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No TCP port');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    for (const [model, width, height, id] of [
      ['og', 800, 480, '00:11:22:33:44:55'],
      ['x', 1872, 1404, '00:11:22:33:44:66'],
    ] as const) {
      const screen: ScreenConfig = {
        screenId: model,
        refresh: 3600,
        pluginId: 'calendar',
        pluginConfig: {},
        screenSize: { width, height },
      };
      screens.push(screen);
      await orchestrator.attachScreen(screen);
      const headers = {
        ID: id,
        Model: model,
        Width: String(width),
        Height: String(height),
      };
      const setup = await (
        await fetch(`${baseUrl}/api/setup`, { headers })
      ).json();
      devices.configure(id, model, 900);
      const auth = { ...headers, 'Access-Token': setup.api_key };
      const display = await (
        await fetch(`${baseUrl}/api/display`, { headers: auth })
      ).json();
      expect(display.status).toBe(0);
      expect(new URL(display.image_url).origin).toBe(baseUrl);
      const result = await fetch(display.image_url, { headers: auth });
      expect(result.status).toBe(200);
      expect(result.headers.get('content-type')).toBe('image/png');
      const png = Buffer.from(await result.arrayBuffer());
      expect(png.subarray(0, 8)).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      );
      expect(png.readUInt32BE(16)).toBe(width);
      expect(png.readUInt32BE(20)).toBe(height);
      expect(png[24]).toBe(1);
      expect(png.length).toBeLessThan(model === 'og' ? 90000 : 750000);
      const alias = await fetch(`${baseUrl}/api/image/${model}`);
      expect(alias.status).toBe(200);
      expect(alias.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await alias.arrayBuffer())).toEqual(png);
      const ingress = await ingressApp.fetch(
        new Request(`${baseUrl}/api/image/${model}`),
        { incoming: { socket: { remoteAddress: '172.30.32.2' } } },
      );
      expect(ingress.status).toBe(200);
      expect(Buffer.from(await ingress.arrayBuffer())).toEqual(png);
    }
  } finally {
    orchestrator.clearScreens();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    rmSync(dir, { recursive: true });
  }
});

test('requires a screen matching the reported device dimensions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-trmnl-x-'));
  try {
    const devices = new DeviceStore(join(dir, 'devices.json'));
    const screen: ScreenConfig = {
      screenId: 'og',
      refresh: 3600,
      pluginId: 'calendar',
      pluginConfig: {},
      screenSize: { width: 800, height: 480 },
    };
    const app = createDeviceApi({
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => [screen],
      getImage: () => Buffer.from('image'),
    });
    const headers = {
      ID: '00:11:22:33:44:55',
      Model: 'x',
      Width: '1872',
      Height: '1404',
    };
    const setup = await (await app.request('/api/setup', { headers })).json();
    devices.configure(headers.ID, 'og', 900);
    const response = await app.request('/api/display', {
      headers: { ...headers, 'Access-Token': setup.api_key },
    });
    expect((await response.json()).status).toBe(202);
    screen.screenSize = { width: 1872, height: 1404 };
    const compatible = await app.request('/api/display', {
      headers: { ...headers, 'Access-Token': setup.api_key },
    });
    expect((await compatible.json()).status).toBe(0);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
