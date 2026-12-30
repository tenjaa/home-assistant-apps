import { logger } from 'hono/logger';

export function requestLogger(write = console.log) {
  return logger((message, ...rest) =>
    write(new Date().toISOString(), message, ...rest),
  );
}
