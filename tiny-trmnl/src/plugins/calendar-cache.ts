import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod';
import type { CalendarEvent } from '../home-assistant.ts';

const eventSchema = z.object({
  start: z.object({
    date: z.string().optional(),
    dateTime: z.string().optional(),
  }),
  end: z.object({
    date: z.string().optional(),
    dateTime: z.string().optional(),
  }),
  summary: z.string().nullish(),
  description: z.string().nullish(),
  location: z.string().nullish(),
  uid: z.string().nullish(),
  recurrence_id: z.string().nullish(),
  rrule: z.string().nullish(),
});

export const calendarEventsSchema = z.array(eventSchema);

const cacheSchema = z.object({
  events: calendarEventsSchema,
  updatedAt: z.iso.datetime(),
});

interface CachedCalendar {
  events: CalendarEvent[];
  updatedAt: Date;
}

export class CalendarCache {
  private readonly entries = new Map<string, CachedCalendar>();
  private readonly directory?: string;
  private readonly namespace: string;

  constructor(directory?: string, namespace = '') {
    this.directory = directory;
    this.namespace = namespace;
  }

  private filePath(entity: string): string {
    const key = createHash('sha256')
      .update(JSON.stringify([this.namespace, entity]))
      .digest('hex');
    return join(this.directory ?? '', `${key}.json`);
  }

  get(entity: string): CachedCalendar | undefined {
    const entry = this.entries.get(entity);
    if (entry || !this.directory) return entry;
    try {
      const saved = cacheSchema.parse(
        JSON.parse(readFileSync(this.filePath(entity), 'utf8')),
      );
      const cached = {
        events: saved.events,
        updatedAt: new Date(saved.updatedAt),
      };
      this.entries.set(entity, cached);
      return cached;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error(`[${entity}] Could not read calendar cache`, error);
      }
      return undefined;
    }
  }

  set(entity: string, entry: CachedCalendar): void {
    this.entries.set(entity, entry);
    if (!this.directory) return;
    const path = this.filePath(entity);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      mkdirSync(this.directory, { recursive: true });
      writeFileSync(temporary, JSON.stringify(entry), { mode: 0o600 });
      renameSync(temporary, path);
    } catch (error) {
      console.error(`[${entity}] Could not write calendar cache`, error);
      try {
        unlinkSync(temporary);
      } catch {
        // The temporary file may not have been created.
      }
    }
  }
}
