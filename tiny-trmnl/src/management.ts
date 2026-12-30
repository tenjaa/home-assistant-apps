import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { Hono } from 'hono';
import * as z from 'zod';
import { parseScreenConfigs, type ScreenConfig } from './config.ts';
import { type DeviceStore, normalizeDeviceId } from './devices.ts';

interface ManagementServices {
  screensPath: string;
  baseUrl?: string;
  getScreens(): ScreenConfig[];
  getRawScreens?(): unknown[];
  validateScreen(screen: ScreenConfig): void;
  saveScreens(
    screens: ScreenConfig[],
    storedScreens?: unknown[],
  ): Promise<void>;
  preview(screen: ScreenConfig): Promise<string>;
  getCalendars(): Promise<{ entity_id: string; name: string }[]>;
  devices: DeviceStore;
}

export function customServerUrl(baseUrl: string | undefined): string | null {
  try {
    if (!baseUrl) return null;
    const url = new URL(baseUrl);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '0.0.0.0' ||
      host.startsWith('127.') ||
      host === '[::]' ||
      host === '[::1]' ||
      /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\]$/.test(host)
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function normalizeScreenConfigs(raw: unknown): ScreenConfig[] {
  if (!Array.isArray(raw)) return parseScreenConfigs(raw);
  const screens = parseScreenConfigs(
    raw.map((screen) =>
      screen && typeof screen === 'object' && !Array.isArray(screen)
        ? { ...screen, pluginConfig: {} }
        : screen,
    ),
  );
  return screens.map((screen, index) => ({
    ...screen,
    // Plugin validation, not core validation, owns malformed plugin settings.
    pluginConfig:
      raw[index].pluginConfig === undefined ? {} : raw[index].pluginConfig,
  }));
}

function invalidScreens(
  services: ManagementServices,
): Record<string, { message: string; config: unknown }> {
  const configs = services.getRawScreens?.() ?? services.getScreens();
  const normalized = normalizeScreenConfigs(configs);
  return Object.fromEntries(
    normalized.flatMap((screen, index) => {
      try {
        services.validateScreen(screen);
        return [];
      } catch (error) {
        return [
          [
            screen.screenId,
            { message: errorMessage(error), config: configs[index] },
          ],
        ];
      }
    }),
  );
}

export function createManagementApp(services: ManagementServices): Hono {
  const app = new Hono();
  let saving = false;

  app.get('/', (c) =>
    c.html(readFileSync(new URL('../web/index.html', import.meta.url), 'utf8')),
  );
  for (const [name, contentType] of [
    ['app.js', 'text/javascript'],
    ['style.css', 'text/css'],
  ]) {
    app.get(`/ui/${name}`, (c) =>
      c.body(
        readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8'),
        200,
        { 'Content-Type': `${contentType}; charset=utf-8` },
      ),
    );
  }
  app.use('/api/config/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const origin = c.req.header('origin');
    if (c.req.method === 'POST') {
      if (!c.req.header('content-type')?.match(/^application\/json(?:\s*;|$)/i))
        return c.json({ error: 'Expected application/json' }, 415);
      if (origin) {
        let allowed = false;
        try {
          const url = new URL(origin);
          allowed =
            (url.protocol === 'http:' || url.protocol === 'https:') &&
            url.host === c.req.header('host');
        } catch {
          // Invalid origins are rejected below.
        }
        if (!allowed)
          return c.json(
            { error: 'Cross-origin configuration requests are not allowed' },
            403,
          );
      }
    }
    await next();
  });
  app.get('/api/config/screens', (c) =>
    c.json({
      screenConfigs: services.getScreens(),
      invalidScreens: invalidScreens(services),
    }),
  );
  app.get('/api/config/devices', (c) =>
    c.json({
      devices: services.devices.list(),
      customServerUrl: customServerUrl(services.baseUrl),
    }),
  );
  app.get('/api/config/devices/:id/logs', (c) => {
    const id = normalizeDeviceId(c.req.param('id'));
    const device = id && services.devices.get(id);
    if (!device) return c.json({ error: 'Device not found' }, 404);
    return c.json({ logs: device.logs });
  });
  app.post('/api/config/devices', async (c) => {
    try {
      const body = z
        .object({
          id: z.string(),
          screenId: z.string().nullable(),
          refresh: z.int().min(60).max(86400),
        })
        .parse(await c.req.json());
      const id = normalizeDeviceId(body.id);
      const device = id && services.devices.get(id);
      if (!id || !device) return c.json({ error: 'Device not found' }, 404);
      if (body.screenId !== null) {
        const screen = normalizeScreenConfigs(services.getScreens()).find(
          (item) => item.screenId === body.screenId,
        );
        if (!screen) return c.json({ error: 'Screen not found' }, 400);
        if (
          screen.screenSize.width !== device.width ||
          screen.screenSize.height !== device.height
        )
          return c.json(
            { error: 'Screen dimensions must match the device' },
            400,
          );
      }
      services.devices.configure(id, body.screenId, body.refresh);
      return c.json({ devices: services.devices.list() });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  app.post('/api/config/remove-device', async (c) => {
    try {
      const body = z.object({ id: z.string() }).parse(await c.req.json());
      const id = normalizeDeviceId(body.id);
      if (!id || !services.devices.get(id))
        return c.json({ error: 'Device not found' }, 404);
      services.devices.remove(id);
      return c.json({ devices: services.devices.list() });
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });
  app.get('/api/config/calendars', async (c) => {
    try {
      return c.json({ calendars: await services.getCalendars() });
    } catch (error) {
      console.error('[config] Calendar discovery failed', error);
      return c.json({ error: errorMessage(error) }, 502);
    }
  });
  app.post('/api/config/:action', async (c) => {
    const action = c.req.param('action');
    if (action !== 'screens' && action !== 'preview') return c.notFound();
    let screens: ScreenConfig[];
    let storedScreens: unknown[];
    try {
      const body: unknown = await c.req.json();
      const raw =
        action === 'preview'
          ? [body]
          : Array.isArray(body)
            ? body
            : body && typeof body === 'object' && 'screenConfigs' in body
              ? body.screenConfigs
              : undefined;
      screens = normalizeScreenConfigs(raw);
      storedScreens = [...screens];
      const existingInvalid =
        action === 'screens' ? invalidScreens(services) : {};
      for (const [index, screen] of screens.entries()) {
        try {
          services.validateScreen(screen);
        } catch (error) {
          const existing = existingInvalid[screen.screenId];
          if (
            action !== 'screens' ||
            !existing ||
            !Array.isArray(raw) ||
            !isDeepStrictEqual(raw[index], existing.config)
          ) {
            throw error;
          }
          storedScreens[index] = existing.config;
        }
      }
    } catch (error) {
      console.error('[config] Invalid configuration', error);
      return c.json({ error: errorMessage(error) }, 400);
    }
    if (action === 'preview') {
      try {
        const screen = screens[0];
        if (!screen) throw new Error('Expected one screen');
        return c.html(await services.preview(screen));
      } catch (error) {
        console.error('[config] Preview failed', error);
        return c.json({ error: errorMessage(error) }, 500);
      }
    }
    if (saving)
      return c.json(
        { error: 'A save is already in progress. Please retry.' },
        409,
      );
    saving = true;
    try {
      await services.saveScreens(screens, storedScreens);
      return c.json({
        message: 'Screen config updated',
        screenConfigs: services.getScreens(),
        invalidScreens: invalidScreens(services),
        screensPath: services.screensPath,
      });
    } catch (error) {
      console.error('[config] Save failed', error);
      return c.json({ error: errorMessage(error) }, 500);
    } finally {
      saving = false;
    }
  });
  return app;
}
