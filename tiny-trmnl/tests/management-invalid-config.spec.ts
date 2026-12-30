import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import {
  loadRuntimeConfig,
  parseScreenConfigs,
  writeScreenConfigs,
} from '../src/config.ts';
import { DeviceStore } from '../src/devices.ts';
import { HomeAssistantApi } from '../src/home-assistant.ts';
import {
  createManagementApp,
  normalizeScreenConfigs,
} from '../src/management.ts';
import { PluginFactory } from '../src/plugins/plugin-factory.ts';

const valid = {
  screenId: 'valid',
  pluginId: 'calendar',
  pluginConfig: { calendars: [] },
  refresh: 3600,
  screenSize: { width: 200, height: 100 },
};

const legacy = [
  {
    ...valid,
    screenId: 'weather',
    pluginId: 'weather',
    pluginConfig: { old: [1, { untouched: true }] },
    extra: 'keep',
  },
  {
    ...valid,
    screenId: 'broken',
    pluginConfig: { calendars: [{ entity: 'invalid', label: 'A' }] },
  },
  { ...valid, screenId: 'null', pluginConfig: null },
  { ...valid, screenId: 'string', pluginConfig: 'original' },
  { ...valid, screenId: 'array', pluginConfig: ['original'] },
  {
    screenId: 'missing',
    pluginId: 'calendar',
    refresh: 3600,
    extra: { retained: true },
  },
];

let directory: string;
test.beforeEach(() => {
  directory = join(process.cwd(), `.test-invalid-config-${randomUUID()}`);
  mkdirSync(directory);
});
test.afterEach(() => rmSync(directory, { recursive: true, force: true }));

function fixture(initial: unknown[] = [valid, ...legacy]) {
  let raw = structuredClone(initial);
  let screens = normalizeScreenConfigs(raw);
  let saves = 0;
  const factory = new PluginFactory(new HomeAssistantApi('http://unused', ''));
  const screensPath = join(directory, 'screens.json');
  writeScreenConfigs(screensPath, raw);
  const app = createManagementApp({
    screensPath,
    getScreens: () => screens,
    getRawScreens: () => raw,
    validateScreen: (screen) => factory.validateScreenConfig(screen),
    saveScreens: async (next, stored = next) => {
      writeScreenConfigs(screensPath, stored);
      screens = next;
      raw = stored;
      saves++;
    },
    preview: async () => '<h1>preview</h1>',
    getCalendars: async () => [],
    devices: new DeviceStore(join(directory, 'devices.json')),
  });
  return {
    app,
    screensPath,
    saves: () => saves,
    post: (body: unknown, action = 'screens') =>
      app.request(`/api/config/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  };
}

test('reports original invalid configs and preserves them through unrelated saves and reload', async () => {
  const { app, post, screensPath } = fixture();
  const response = await app.request('/api/config/screens');
  expect(response.status).toBe(200);
  const original = await response.json();
  expect(Object.keys(original.invalidScreens)).toEqual(
    legacy.map((screen) => screen.screenId),
  );
  for (const screen of legacy) {
    expect(original.invalidScreens[screen.screenId].config).toEqual(screen);
    expect(original.invalidScreens[screen.screenId].message).toEqual(
      expect.any(String),
    );
  }
  expect(
    original.screenConfigs.find(
      (screen: { screenId: string }) => screen.screenId === 'missing',
    ).screenSize,
  ).toEqual({ width: 800, height: 480 });
  const save = await post({
    screenConfigs: [{ ...valid, refresh: 7200 }, ...legacy],
  });
  expect(save.status).toBe(200);
  const saved = await save.json();
  expect(saved.invalidScreens).toEqual(original.invalidScreens);
  expect(JSON.parse(readFileSync(screensPath, 'utf8'))).toEqual([
    { ...valid, refresh: 7200 },
    ...legacy,
  ]);
  const reloaded = fixture(JSON.parse(readFileSync(screensPath, 'utf8')));
  expect(
    (await (await reloaded.app.request('/api/config/screens')).json())
      .invalidScreens,
  ).toEqual(original.invalidScreens);
});

test('rejects new and modified invalid configs and invalid previews without mutation', async () => {
  const { app, post, saves, screensPath } = fixture();
  const original = readFileSync(screensPath, 'utf8');
  for (const modified of [
    legacy.map((screen, index) =>
      index === 0 ? { ...screen, refresh: 7200 } : screen,
    ),
    legacy.map((screen, index) =>
      index === 0 ? { ...screen, extra: 'changed' } : screen,
    ),
    legacy.map((screen, index) =>
      index === 0 ? { ...screen, pluginConfig: {} } : screen,
    ),
    [...legacy, { ...valid, screenId: 'new-invalid', pluginId: 'unknown' }],
    [...legacy, { ...valid, screenId: 'new-null', pluginConfig: null }],
  ]) {
    expect((await post([valid, ...modified])).status).toBe(400);
  }
  for (const screen of legacy)
    expect((await post(screen, 'preview')).status).toBe(400);
  expect(saves()).toBe(0);
  expect(readFileSync(screensPath, 'utf8')).toBe(original);
  expect(
    (await (await app.request('/api/config/screens')).json()).invalidScreens
      .weather.config,
  ).toEqual(legacy[0]);
});

test('allows repairing and explicitly deleting invalid screens', async () => {
  const { post } = fixture();
  const repaired = { ...valid, screenId: 'weather' };
  const save = await post([valid, repaired, ...legacy.slice(1)]);
  expect(save.status).toBe(200);
  expect((await save.json()).invalidScreens.weather).toBeUndefined();
  const removed = await post([valid, repaired]);
  expect(removed.status).toBe(200);
  expect((await removed.json()).invalidScreens).toEqual({});
  expect((await post([])).status).toBe(200);
});

test('validates core bounds before any legacy exemption and keeps strict parsing as the default', async () => {
  const { post, saves } = fixture();
  for (const unsafe of [
    { refresh: 0 },
    { refresh: 2_147_484 },
    { refresh: 1.5 },
    { screenSize: { width: 8193, height: 1 } },
    { screenSize: { width: 8192, height: 8192 } },
    { screenSize: { width: -1, height: 100 } },
    { screenSize: null },
    { screenId: '' },
    { pluginId: '' },
  ]) {
    const invalid = { ...legacy[0], ...unsafe };
    expect(() => normalizeScreenConfigs([valid, invalid])).toThrow();
    expect((await post([valid, invalid, ...legacy.slice(1)])).status).toBe(400);
  }
  expect(() => normalizeScreenConfigs([valid, valid])).toThrow(/Duplicate/);
  for (const entry of [null, 'screen', [], {}])
    expect(() => normalizeScreenConfigs([entry])).toThrow();
  expect(() =>
    parseScreenConfigs([{ ...valid, pluginConfig: null }]),
  ).toThrow();
  expect(saves()).toBe(0);
  writeFileSync(
    join(directory, 'options.json'),
    JSON.stringify({
      baseUrl: 'http://example.test',
      ha: { baseUrl: 'http://unused', token: '' },
    }),
  );
  expect(() => loadRuntimeConfig(directory)).toThrow();
  const loaded = loadRuntimeConfig(directory, (path) =>
    normalizeScreenConfigs(JSON.parse(readFileSync(path, 'utf8'))),
  );
  expect(loaded.screenConfigs).toHaveLength(7);
  expect(
    loaded.screenConfigs.find((screen) => screen.screenId === 'null')
      ?.pluginConfig,
  ).toBeNull();
});

test('server starts with malformed and unknown plugins, retains valid screens and raw storage', async () => {
  test.setTimeout(90000);
  writeFileSync(
    join(directory, 'options.json'),
    JSON.stringify({
      baseUrl: 'http://example.test',
      ha: { baseUrl: 'http://unused', token: '' },
    }),
  );
  const path = join(directory, 'screens.json');
  writeScreenConfigs(path, [valid, ...legacy]);
  const original = readFileSync(path, 'utf8');
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../src/server.ts', import.meta.url))],
    {
      env: { ...process.env, DATA_DIR: directory },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (data) => {
    output += data.toString();
  });
  child.stderr.on('data', (data) => {
    output += data.toString();
  });
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => resolve()),
  );
  try {
    await expect
      .poll(
        () => {
          if (child.exitCode !== null) throw new Error(output);
          return output.includes(
            'Home Assistant ingress listening on port 8099',
          );
        },
        { timeout: 60000 },
      )
      .toBe(true);
    expect(child.exitCode).toBeNull();
    expect((await fetch('http://127.0.0.1:8080/api/html/valid')).status).toBe(
      200,
    );
    for (const screen of legacy) {
      const response = await fetch(
        `http://127.0.0.1:8080/api/html/${screen.screenId}`,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Invalid screen configuration');
    }
    expect(readFileSync(path, 'utf8')).toBe(original);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
});

test('server rejects unsafe core fields before rendering or scheduling any screens', async () => {
  writeFileSync(
    join(directory, 'options.json'),
    JSON.stringify({
      baseUrl: 'http://example.test',
      ha: { baseUrl: 'http://unused', token: '' },
    }),
  );
  const path = join(directory, 'screens.json');
  for (const unsafe of [
    { ...legacy[0], refresh: 2_147_484 },
    { ...legacy[0], screenSize: { width: 8192, height: 8192 } },
    { ...legacy[0], screenId: 'valid' },
  ]) {
    writeScreenConfigs(path, [valid, unsafe]);
    const original = readFileSync(path, 'utf8');
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('../src/server.ts', import.meta.url))],
      {
        env: { ...process.env, DATA_DIR: directory },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    child.stdout.on('data', (data) => {
      output += data.toString();
    });
    child.stderr.on('data', (data) => {
      output += data.toString();
    });
    const closed = new Promise<void>((resolve) =>
      child.once('close', () => resolve()),
    );
    try {
      await expect
        .poll(() => child.exitCode, { timeout: 10000 })
        .not.toBeNull();
      await closed;
      expect(child.exitCode).not.toBe(0);
      expect(output).not.toContain('Attaching');
      expect(output).not.toContain('Scheduling refresh');
      expect(readFileSync(path, 'utf8')).toBe(original);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed;
    }
  }
});
