import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createDeviceApi } from '../src/device-api.ts';
import { DeviceStore } from '../src/devices.ts';
import { officialFirmwareUpdate } from '../src/firmware.ts';

const origin = 'https://trmnl-fw.s3.us-east-2.amazonaws.com';
const ogUrl = `${origin}/trmnl_og/FW1.8.23.bin`;
const xUrl = `${origin}/trmnl_x/FW1.8.23.bin`;

test('selects only newer, model-specific official production artifacts', async () => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    expect(init?.redirect).toBe('error');
    if (url === 'https://trmnl.com/api/firmware')
      return Response.json({
        data: [
          {
            model: 'og_png',
            latest: '1.8.23',
            url: ogUrl,
            versions: ['1.8.16', '1.8.23'].map((version) => ({
              version,
              url: `${origin}/trmnl_og/FW${version}.bin`,
            })),
          },
          {
            model: 'v2',
            latest: '1.8.23',
            url: xUrl,
            versions: ['1.8.22', '1.8.23'].map((version) => ({
              version,
              url: `${origin}/trmnl_x/FW${version}.bin`,
            })),
          },
        ],
      });
    return new Response(null, {
      headers: {
        'content-length': '1234',
        'content-type': 'application/octet-stream',
      },
    });
  };
  try {
    expect(await officialFirmwareUpdate('og', '1.8.16')).toBe(ogUrl);
    expect(await officialFirmwareUpdate('x', '1.8.22')).toBe(xUrl);
    expect(await officialFirmwareUpdate('og', '1.8.23')).toBeUndefined();
    expect(await officialFirmwareUpdate('og', '1.9.0')).toBeUndefined();
    expect(await officialFirmwareUpdate('og', '1.8.23+custom')).toBeUndefined();
    expect(await officialFirmwareUpdate('og', '1.8.1')).toBeUndefined();
    expect(await officialFirmwareUpdate('unknown', '1.8.1')).toBeUndefined();
    expect(await officialFirmwareUpdate(null, null)).toBeUndefined();
    expect(calls.filter((call) => call.startsWith('HEAD'))).toEqual([
      `HEAD ${ogUrl}`,
      `HEAD ${xUrl}`,
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

test('fails closed for malformed catalogues, URLs and unavailable artifacts', async () => {
  const original = globalThis.fetch;
  const good = {
    model: 'og_png',
    latest: '1.8.23',
    url: ogUrl,
    versions: ['1.8.1', '1.8.23'].map((version) => ({
      version,
      url: `${origin}/trmnl_og/FW${version}.bin`,
    })),
  };
  try {
    for (const data of [
      [],
      [good, good],
      [{ ...good, versions: [] }],
      [{ ...good, latest: '1.8.23-beta' }],
      [{ ...good, url: 'https://evil.example/firmware.bin' }],
      [{ ...good, url: `${origin}/trmnl_x/FW1.8.23.bin` }],
    ]) {
      globalThis.fetch = async () => Response.json({ data });
      expect(await officialFirmwareUpdate('og', '1.8.1')).toBeUndefined();
    }
    for (const artifact of [
      new Response(null, { status: 404 }),
      new Response(null),
      new Response(null, { headers: { 'content-length': '0' } }),
      new Response(null, {
        headers: { 'content-length': '1234', 'content-type': 'text/html' },
      }),
    ]) {
      globalThis.fetch = async (input) =>
        String(input) === 'https://trmnl.com/api/firmware'
          ? Response.json({ data: [good] })
          : artifact;
      expect(await officialFirmwareUpdate('og', '1.8.1')).toBeUndefined();
    }
    globalThis.fetch = async () => {
      throw new Error('offline or redirected');
    };
    expect(await officialFirmwareUpdate('og', '1.8.1')).toBeUndefined();
    globalThis.fetch = async () => new Response('unavailable', { status: 503 });
    expect(await officialFirmwareUpdate('og', '1.8.1')).toBeUndefined();
    globalThis.fetch = async () => new Response('not json');
    expect(await officialFirmwareUpdate('og', '1.8.1')).toBeUndefined();
  } finally {
    globalThis.fetch = original;
  }
});

test('advertises updates on authenticated display responses without a time restriction', async () => {
  const dir = mkdtempSync(join(process.cwd(), 'firmware-test-'));
  try {
    const devices = new DeviceStore(join(dir, 'devices.json'));
    const headers = {
      ID: '12:34:56:78:90:ab',
      Model: 'og',
      'FW-Version': '1.8.1',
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
      firmwareUpdate: async (model, version) =>
        model === 'og' && version === '1.8.1' ? ogUrl : undefined,
    });
    const setup = await (await app.request('/api/setup', { headers })).json();
    devices.configure('12:34:56:78:90:AB', 'screen', 900);
    expect((await app.request('/api/display', { headers })).status).toBe(401);
    const auth = { ...headers, 'Access-Token': setup.api_key };
    const display = await (
      await app.request('/api/display', { headers: auth })
    ).json();
    expect(display).toMatchObject({
      status: 0,
      update_firmware: true,
      firmware_url: ogUrl,
      reset_firmware: false,
    });
    const unknown = await (
      await app.request('/api/display', {
        headers: { ...auth, Model: 'unknown' },
      })
    ).json();
    expect(unknown).toMatchObject({
      update_firmware: false,
      firmware_url: null,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
