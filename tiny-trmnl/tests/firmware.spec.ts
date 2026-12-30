import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createDeviceApi } from '../src/device-api.ts';
import { DeviceStore } from '../src/devices.ts';
import { FirmwareUpdates } from '../src/firmware.ts';

const catalogUrl = 'https://trmnl.com/api/firmware';
const origin = 'https://trmnl-fw.s3.us-east-2.amazonaws.com';
const ogUrl = `${origin}/trmnl_og/FW1.8.23.bin`;
const xUrl = `${origin}/trmnl_x/FW1.8.23.bin`;
const headers = (model: string, version: string) =>
  new Headers({
    Model: model,
    'FW-Version': version,
    ...(model === 'x' ? { 'Battery-Count': '2', 'Battery-Health': '100' } : {}),
  });
const catalog = [
  {
    model: 'og_png',
    latest: '1.8.23',
    url: ogUrl,
    versions: ['1.7.8', '1.8.16', '1.8.17', '1.8.22', '1.8.23'].map(
      (version) => ({
        version,
        url: `${origin}/trmnl_og/FW${version}.bin`,
      }),
    ),
  },
  {
    model: 'v2',
    latest: '1.8.23',
    url: xUrl,
    versions: ['1.8.16', '1.8.22', '1.8.23'].map((version) => ({
      version,
      url: `${origin}/trmnl_x/FW${version}.bin`,
    })),
  },
];
const artifact = () =>
  new Response(null, {
    headers: {
      'content-length': '1234',
      'content-type': 'application/octet-stream',
    },
  });

test('selects only newer, known, unambiguous stock model versions', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  let now = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    expect(init?.redirect).toBe('error');
    return url === catalogUrl ? Response.json({ data: catalog }) : artifact();
  };
  try {
    const updates = new FirmwareUpdates(() => now);
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    await updates.refresh();
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBe(ogUrl);
    expect(updates.getUpdate(headers('x', '1.8.16'))).toBe(xUrl);
    expect(updates.getUpdate(headers('og', '1.7.8'))).toBeUndefined();
    expect(updates.getUpdate(headers('og', '1.8.16'))).toBeUndefined();
    expect(
      updates.getUpdate(new Headers({ Model: 'x', 'FW-Version': '1.8.16' })),
    ).toBeUndefined();
    expect(updates.getUpdate(headers('og', '1.8.23'))).toBeUndefined();
    expect(updates.getUpdate(headers('og', '1.9.0'))).toBeUndefined();
    expect(updates.getUpdate(headers('og', '1.8.22+custom'))).toBeUndefined();
    expect(updates.getUpdate(headers('og', '1.8.18'))).toBeUndefined();
    expect(updates.getUpdate(headers('og_4clr', '1.8.22'))).toBeUndefined();
    expect(updates.getUpdate(headers('og_gen2', '1.8.22'))).toBeUndefined();
    expect(updates.getUpdate(new Headers())).toBeUndefined();
    expect(calls.filter((call) => call.startsWith('HEAD')).sort()).toEqual([
      `HEAD ${ogUrl}`,
      `HEAD ${xUrl}`,
    ]);
    now = 24 * 60 * 60 * 1000 - 1;
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBe(ogUrl);
    now = 25 * 60 * 60 * 1000 + 1;
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
  } finally {
    globalThis.fetch = original;
  }
});

test('refreshes daily, withdraws unavailable releases, and recovers on the next check', async () => {
  const originalFetch = globalThis.fetch;
  const originalInterval = globalThis.setInterval;
  let tick: (() => void) | undefined;
  let interval = 0;
  let checks = 0;
  let online = true;
  let now = 0;
  globalThis.setInterval = ((callback: () => void, delay: number) => {
    tick = callback;
    interval = delay;
    return { unref() {} } as unknown as NodeJS.Timeout;
  }) as typeof setInterval;
  globalThis.fetch = async (input) => {
    checks++;
    if (!online) throw new Error('offline');
    return String(input) === catalogUrl
      ? Response.json({ data: catalog })
      : artifact();
  };
  try {
    const updates = new FirmwareUpdates(() => now);
    updates.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(interval).toBe(24 * 60 * 60 * 1000);
    expect(checks).toBe(3);
    now = interval - 1;
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBe(ogUrl);
    expect(checks).toBe(3);
    online = false;
    now = interval;
    tick?.();
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    await new Promise((resolve) => setImmediate(resolve));
    expect(checks).toBe(4);
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    online = true;
    now += interval;
    tick?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(checks).toBe(7);
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBe(ogUrl);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setInterval = originalInterval;
  }
});

test('fails closed for malformed catalogues, URLs and unavailable artifacts', async () => {
  const original = globalThis.fetch;
  const good = catalog[0];
  if (!good) throw new Error('Missing fixture');
  try {
    for (const data of [
      [],
      [good, good],
      [{ ...good, versions: [] }],
      [{ ...good, latest: '1.8.23-beta' }],
      [{ ...good, url: 'https://evil.example/firmware.bin' }],
      [{ ...good, url: xUrl }],
    ]) {
      globalThis.fetch = async () => Response.json({ data });
      const updates = new FirmwareUpdates();
      await updates.refresh();
      expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    }
    for (const response of [
      new Response(null, { status: 404 }),
      new Response(null),
      new Response(null, { headers: { 'content-length': '0' } }),
      new Response(null, {
        headers: { 'content-length': '1234', 'content-type': 'text/html' },
      }),
    ]) {
      globalThis.fetch = async (input) =>
        String(input) === catalogUrl
          ? Response.json({ data: [good] })
          : response;
      const updates = new FirmwareUpdates();
      await updates.refresh();
      expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    }
    const updates = new FirmwareUpdates();
    globalThis.fetch = async (input) =>
      String(input) === catalogUrl
        ? Response.json({ data: [good] })
        : artifact();
    await updates.refresh();
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBe(ogUrl);
    globalThis.fetch = async () => {
      throw new Error('offline or redirected');
    };
    await updates.refresh();
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    globalThis.fetch = async () => new Response('unavailable', { status: 503 });
    await updates.refresh();
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
    globalThis.fetch = async () => new Response('not json');
    await updates.refresh();
    expect(updates.getUpdate(headers('og', '1.8.17'))).toBeUndefined();
  } finally {
    globalThis.fetch = original;
  }
});

test('starts verification lazily and advertises a verified update on a later wake', async () => {
  const dir = mkdtempSync(join(process.cwd(), 'firmware-test-'));
  const original = globalThis.fetch;
  try {
    let checks = 0;
    globalThis.fetch = async (input) => {
      checks++;
      return String(input) === catalogUrl
        ? Response.json({ data: catalog })
        : artifact();
    };
    const devices = new DeviceStore(join(dir, 'devices.json'));
    const deviceHeaders = {
      ID: '12:34:56:78:90:ab',
      Model: 'og',
      'FW-Version': '1.8.17',
      Width: '800',
      Height: '480',
    };
    const app = createDeviceApi({
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => [
        {
          screenId: 'screen',
          refresh: 900,
          pluginId: 'calendar',
          pluginConfig: {},
          screenSize: { width: 800, height: 480 },
        },
      ],
      getImage: () => Buffer.from('image'),
    });
    const setup = await (
      await app.request('/api/setup', { headers: deviceHeaders })
    ).json();
    devices.configure('12:34:56:78:90:AB', 'screen', 900);
    const auth = { ...deviceHeaders, 'Access-Token': setup.api_key };
    const first = await (
      await app.request('/api/display', { headers: auth })
    ).json();
    expect(first.update_firmware).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    const next = await (
      await app.request('/api/display', { headers: auth })
    ).json();
    expect(checks).toBe(3);
    expect(next).toMatchObject({ update_firmware: true, firmware_url: ogUrl });
  } finally {
    globalThis.fetch = original;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('nighttime sleep and firmware updates coexist without blocking display or images', async () => {
  const dir = mkdtempSync(join(process.cwd(), 'firmware-test-'));
  const original = globalThis.fetch;
  let releaseCatalog: ((response: Response) => void) | undefined;
  let releaseArtifact: ((response: Response) => void) | undefined;
  const catalogWait = new Promise<Response>((resolve) => {
    releaseCatalog = resolve;
  });
  const artifactWait = new Promise<Response>((resolve) => {
    releaseArtifact = resolve;
  });
  try {
    globalThis.fetch = async (input) =>
      String(input) === catalogUrl ? catalogWait : artifactWait;
    const updates = new FirmwareUpdates();
    const pending = updates.refresh();
    const devices = new DeviceStore(join(dir, 'devices.json'));
    const deviceHeaders = {
      ID: '12:34:56:78:90:ab',
      Model: 'og',
      'FW-Version': '1.8.17',
      Width: '800',
      Height: '480',
    };
    const app = createDeviceApi({
      devices,
      baseUrl: 'http://example.test',
      getScreens: () => [
        {
          screenId: 'screen',
          refresh: 900,
          pluginId: 'calendar',
          pluginConfig: {},
          screenSize: { width: 800, height: 480 },
        },
        {
          screenId: 'screen-x',
          refresh: 900,
          pluginId: 'calendar',
          pluginConfig: {},
          screenSize: { width: 1872, height: 1404 },
        },
      ],
      getImage: () => Buffer.from('image'),
      getNighttimeSleepSeconds: async () => 15000,
      firmwareUpdate: (requestHeaders) => updates.getUpdate(requestHeaders),
    });
    const setup = await (
      await app.request('/api/setup', { headers: deviceHeaders })
    ).json();
    devices.configure('12:34:56:78:90:AB', 'screen', 900);
    expect(
      (await app.request('/api/display', { headers: deviceHeaders })).status,
    ).toBe(401);
    const auth = { ...deviceHeaders, 'Access-Token': setup.api_key };
    const checkDisplay = async (expected: boolean) => {
      const display = await Promise.race([
        Promise.resolve(app.request('/api/display', { headers: auth })).then(
          (response) => response.json(),
        ),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('display blocked')), 500),
        ),
      ]);
      expect(display).toMatchObject({
        status: 0,
        refresh_rate: 15000,
        update_firmware: expected,
        firmware_url: expected ? ogUrl : null,
        reset_firmware: false,
      });
      const image = await app.request(new URL(display.image_url).pathname, {
        headers: auth,
      });
      expect(await image.text()).toBe('image');
    };
    await checkDisplay(false);
    releaseCatalog?.(Response.json({ data: catalog }));
    await new Promise((resolve) => setImmediate(resolve));
    await checkDisplay(false);
    releaseArtifact?.(artifact());
    await pending;
    await checkDisplay(true);
    const xHeaders = {
      ID: '12:34:56:78:90:ac',
      Model: 'x',
      'FW-Version': '1.8.16',
      'Battery-Count': '2',
      'Battery-Health': '100',
      Width: '1872',
      Height: '1404',
    };
    const xSetup = await (
      await app.request('/api/setup', { headers: xHeaders })
    ).json();
    devices.configure('12:34:56:78:90:AC', 'screen-x', 900);
    const xAuth = { ...xHeaders, 'Access-Token': xSetup.api_key };
    const xDisplay = await (
      await app.request('/api/display', { headers: xAuth })
    ).json();
    expect(xDisplay).toMatchObject({
      status: 0,
      refresh_rate: 15000,
      update_firmware: true,
      firmware_url: xUrl,
    });
    const xWithoutGauge = { ...xAuth };
    delete (xWithoutGauge as Partial<typeof xWithoutGauge>)['Battery-Health'];
    const ambiguous = await (
      await app.request('/api/display', { headers: xWithoutGauge })
    ).json();
    expect(ambiguous).toMatchObject({
      status: 0,
      update_firmware: false,
      firmware_url: null,
    });
    let failRecheck: (() => void) | undefined;
    globalThis.fetch = () =>
      new Promise((_resolve, reject) => {
        failRecheck = () => reject(new Error('offline'));
      });
    const recheck = updates.refresh();
    await checkDisplay(false);
    failRecheck?.();
    await recheck;
    await checkDisplay(false);
    globalThis.fetch = async () => {
      throw new Error('offline');
    };
    await updates.refresh();
    await checkDisplay(false);
  } finally {
    releaseCatalog?.(Response.json({ data: [] }));
    releaseArtifact?.(artifact());
    globalThis.fetch = original;
    rmSync(dir, { recursive: true, force: true });
  }
});
