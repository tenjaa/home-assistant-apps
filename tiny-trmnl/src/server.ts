import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Liquid } from 'liquidjs';
import {
  loadRuntimeConfig,
  type ScreenConfig,
  writeScreenConfigs,
} from './config.ts';
import { DeviceStore } from './devices.ts';
import { HomeAssistantApi } from './home-assistant.ts';
import { createHttpApps } from './http.ts';
import { Orchestrator } from './orchestrator.ts';
import { CalendarCache } from './plugins/calendar-cache.ts';
import { PluginFactory } from './plugins/plugin-factory.ts';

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

const { publicApp, ingressApp } = createHttpApps(
  {
    screensPath,
    baseUrl: appConfig.baseUrl,
    getScreens: () => screenConfigs,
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
