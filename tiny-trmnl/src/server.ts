import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Liquid } from 'liquidjs';
import {
  loadRuntimeConfig,
  loadScreenConfigs,
  type ScreenConfig,
  writeScreenConfigs,
} from './config.ts';
import { DeviceStore } from './devices.ts';
import { HomeAssistantApi } from './home-assistant.ts';
import { createHttpApps } from './http.ts';
import { normalizeScreenConfigs } from './management.ts';
import { Orchestrator } from './orchestrator.ts';
import { CalendarCache } from './plugins/calendar-cache.ts';
import { PluginFactory } from './plugins/plugin-factory.ts';

// ── Load config ──────────────────────────────────────────────────────────────

let rawScreenConfigs: unknown[] = [];
const {
  appConfig,
  dataDir,
  screenConfigs: initialScreenConfigs,
  screensPath,
} = loadRuntimeConfig(undefined, (path) => {
  if (!existsSync(path)) loadScreenConfigs(path);
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const normalized = normalizeScreenConfigs(raw);
  rawScreenConfigs = Array.isArray(raw) ? raw : [];
  return normalized;
});
console.log(`[config] Using data directory ${dataDir}`);
console.log(`[config] Active screen config file ${screensPath}`);
let screenConfigs = initialScreenConfigs;
const devices = new DeviceStore(join(dataDir, 'devices.json'));

// ── Orchestrator ─────────────────────────────────────────────────────────────

const homeAssistantApi = new HomeAssistantApi(
  appConfig.ha.baseUrl,
  appConfig.ha.token,
);
const nighttimeEntity = appConfig.ha.nighttimeEntity;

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
  storedScreenConfigs: unknown[] = nextScreenConfigs,
): Promise<void> {
  await orchestrator.replaceScreens(nextScreenConfigs, () =>
    writeScreenConfigs(screensPath, storedScreenConfigs),
  );
  screenConfigs = nextScreenConfigs;
  rawScreenConfigs = storedScreenConfigs;
}

console.log(`Attaching ${screenConfigs.length} screen(s)...`);
for (const screen of screenConfigs) {
  console.log(
    `[${screen.screenId}] plugin=${screen.pluginId} refresh=${screen.refresh}s`,
  );
  await orchestrator.attachScreen(screen);
}

// ── HTTP server ───────────────────────────────────────────────────────────────

const { publicApp, ingressApp } = createHttpApps(
  {
    screensPath,
    baseUrl: appConfig.baseUrl,
    getScreens: () => screenConfigs,
    getRawScreens: () => rawScreenConfigs,
    validateScreen: (screen) => pluginFactory.validateScreenConfig(screen),
    saveScreens: applyScreenConfigs,
    preview: (screen) => orchestrator.preview(screen),
    getCalendars: () => homeAssistantApi.fetchCalendars(),
    devices,
  },
  {
    devices,
    baseUrl: appConfig.baseUrl,
    getNighttimeSleepSeconds: nighttimeEntity
      ? () => homeAssistantApi.nighttimeSleepSeconds(nighttimeEntity)
      : undefined,
    getScreens: () => screenConfigs,
    getImage: (id) => orchestrator.getScreen(id)?.image,
  },
  (id) => orchestrator.getScreen(id)?.html,
);

serve({ fetch: publicApp.fetch, port: 8080 }, (info) => {
  console.log(`Device and image server listening on port ${info.port}`);
});
serve({ fetch: ingressApp.fetch, port: 8099 }, (info) => {
  console.log(`Home Assistant ingress listening on port ${info.port}`);
});
