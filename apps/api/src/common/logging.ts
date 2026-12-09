import { ConsoleLogger, Logger } from '@nestjs/common';
import type { LogLevel } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AppConfig } from '../config/env.ts';
import type { ApiRequest, ApiResponse } from './http.ts';

const LEVELS: LogLevel[] = ['verbose', 'debug', 'log', 'warn', 'error', 'fatal'];

/** The logger the whole API writes through. Readable lines in development, one JSON object per line in production. */
export function createLogger(c: AppConfig['logging']): ConsoleLogger {
  return new ConsoleLogger({ logLevels: LEVELS.slice(LEVELS.indexOf(c.level)), json: c.json, colors: !c.json });
}

/** Paths that are called all the time by a load balancer or scheduler and would drown the log. */
const QUIET_PATHS = new Set(['/health', '/client-logs']);

const log = new Logger('Request');

/**
 * Gives every request an id (also sent back as X-Request-Id, and shown in every error body) and writes ONE line when it ends:
 * who, what, the answer and how long it took. Searching the log for the id from an error report finds this line, and any
 * error detail logged for the same request.
 *
 * Deliberately never logged: the query string, headers, cookies or the body, because they can hold passwords, tokens and
 * medical or payment details. Only the path is kept, and no route puts a secret in its path.
 */
export function requestLogging(req: ApiRequest, res: ApiResponse, next: () => void) {
  req.id = randomUUID();
  res.setHeader('X-Request-Id', req.id);
  const started = process.hrtime.bigint();
  res.on('close', () => {
    const path = req.originalUrl.split('?')[0];
    if (QUIET_PATHS.has(path) && res.statusCode < 400) return;
    const ms = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
    const status = res.statusCode;
    const aborted = !res.writableFinished; // the caller hung up before the answer was sent
    const reason = res.locals.logReason as string | undefined;
    const line = [
      `${req.method} ${path} ${aborted ? 'aborted' : status} ${ms}ms`,
      req.user ? `user=${req.user.id} (${req.user.role})` : 'user=-',
      `id=${req.id}`,
      reason ? `- ${reason}` : '',
    ].filter(Boolean).join(' ');
    if (status >= 500) log.error(line);
    else if (status >= 400 || aborted) log.warn(line);
    else log.log(line);
  });
  next();
}
