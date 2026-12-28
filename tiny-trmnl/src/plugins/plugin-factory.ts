import type { ScreenConfig } from '../config.ts';
import type { HomeAssistantApi } from '../home-assistant.ts';
import { CalendarPlugin, ZodCalendarPluginConfig } from './calendar.ts';
import { CalendarCache } from './calendar-cache.ts';
import { WeatherPlugin, ZodWeatherPluginConfig } from './weather.ts';

export interface Plugin {
  readonly pluginId: string;
  readonly screenId: string;

  getData(): Promise<object>;
}

export class PluginFactory {
  private readonly ha: HomeAssistantApi;
  private readonly calendarCache: CalendarCache;

  constructor(ha: HomeAssistantApi, calendarCache = new CalendarCache()) {
    this.ha = ha;
    this.calendarCache = calendarCache;
  }

  validateScreenConfig(screenConfig: ScreenConfig): void {
    void this.createScreen(screenConfig);
  }

  createScreen(screenConfig: ScreenConfig): Plugin {
    switch (screenConfig.pluginId) {
      case 'calendar':
        return new CalendarPlugin(
          screenConfig.screenId,
          this.ha,
          ZodCalendarPluginConfig.parse(screenConfig.pluginConfig),
          this.calendarCache,
        );
      case 'weather':
        return new WeatherPlugin(
          screenConfig.screenId,
          ZodWeatherPluginConfig.parse(screenConfig.pluginConfig),
        );

      default:
        throw new Error(`Unknown plugin id ${screenConfig.pluginId}`);
    }
  }
}
