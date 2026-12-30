import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { Liquid } from 'liquidjs';
import {
  loadRuntimeConfig,
  type ScreenConfig,
  writeScreenConfigs,
} from './config.ts';
import { createDeviceApi } from './device-api.ts';
import { DeviceStore } from './devices.ts';
import { FirmwareUpdates } from './firmware.ts';
import { HomeAssistantApi } from './home-assistant.ts';
import { createManagementApp } from './management.ts';
import { Orchestrator } from './orchestrator.ts';
import { CalendarCache } from './plugins/calendar-cache.ts';
import { PluginFactory } from './plugins/plugin-factory.ts';
import { requestLogger } from './request-logger.ts';

// ── Load config ──────────────────────────────────────────────────────────────

const {
  appConfig,
  dataDir,
  screenConfigs: initialScreenConfigs,
  screensPath,
} = loadRuntimeConfig();
console.log(`[config] Using data directory ${dataDir}`);
console.log(`[config] Active screen config file ${screensPath}`);
let screenConfigs = initialScreenConfigs;
const devices = new DeviceStore(join(dataDir, 'devices.json'));
const firmware = new FirmwareUpdates();
firmware.start();

// ── Orchestrator ─────────────────────────────────────────────────────────────

const homeAssistantApi = new HomeAssistantApi(
  appConfig.ha.baseUrl,
  appConfig.ha.token,
);

const pluginFactory = new PluginFactory(
  homeAssistantApi,
  new CalendarCache(join(dataDir, 'calendar-cache'), appConfig.ha.baseUrl),
);

const orchestrator = new Orchestrator(
  new Liquid({
    root: new URL('./../templates', import.meta.url).pathname,
    extname: '.liquid',
  }),
  pluginFactory,
);

async function applyScreenConfigs(
  nextScreenConfigs: ScreenConfig[],
): Promise<void> {
  for (const screenConfig of nextScreenConfigs) {
    pluginFactory.validateScreenConfig(screenConfig);
  }

  await orchestrator.replaceScreens(nextScreenConfigs, () =>
    writeScreenConfigs(screensPath, nextScreenConfigs),
  );
  screenConfigs = nextScreenConfigs;
}

console.log(`Attaching ${screenConfigs.length} screen(s)...`);
for (const screen of screenConfigs) {
  console.log(
    `[${screen.screenId}] plugin=${screen.pluginId} refresh=${screen.refresh}s`,
  );
  await orchestrator.attachScreen(screen);
}

// ── HTTP server ───────────────────────────────────────────────────────────────

const app = new Hono();

app.use(requestLogger());

app.route(
  '/',
  createManagementApp({
    screensPath,
    getScreens: () => screenConfigs,
    validateScreen: (screen) => pluginFactory.validateScreenConfig(screen),
    saveScreens: applyScreenConfigs,
    preview: (screen) => orchestrator.preview(screen),
    getCalendars: () => homeAssistantApi.fetchCalendars(),
    devices,
  }),
);

app.route(
  '/',
  createDeviceApi({
    devices,
    baseUrl: appConfig.baseUrl,
    getScreens: () => screenConfigs,
    getImage: (id) => orchestrator.getScreen(id)?.image,
    firmwareUpdate: (headers) => firmware.getUpdate(headers),
  }),
);

app.get('/api/html/:screenId', async (c) => {
  const screenId = c.req.param('screenId');

  const screen = orchestrator.getScreen(screenId);
  if (!screen) {
    return c.text('Screen not found', 404);
  }

  return c.html(screen.html);
});

app.get('/api/image/:screenId', (c) => {
  const screenId = c.req.param('screenId');

  const screen = orchestrator.getScreen(screenId);
  if (!screen) {
    return c.text('Screen not found', 404);
  } else {
    return c.body(new Uint8Array(screen.image), 200, {
      'content-type': 'image/png',
    });
  }
});

serve({ fetch: app.fetch, port: 8080 }, (info) => {
  console.log(`Server running on http://localhost:${info.port}`);
});
