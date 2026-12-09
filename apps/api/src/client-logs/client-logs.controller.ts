import { Body, Controller, HttpCode, Inject, Logger, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/decorators.ts';
import { parse } from '../common/validate.ts';
import { RateLimiter } from '../common/rate-limiter.ts';
import type { ApiRequest } from '../common/http.ts';

/** At most this many reports per address per minute. The portal sends far fewer; the rest would be a flood, not a bug report. */
const MAX_PER_MINUTE = 30;

const Report = z.object({
  /** render: a screen crashed. error / promise: a script error nothing caught. api: a request failed with a server error or no answer. */
  kind: z.enum(['render', 'error', 'promise', 'api']),
  message: z.string().max(500),
  stack: z.string().max(4_000).optional(),
  /** The portal address the person was on (no query string) and, for api, the API address that failed. */
  page: z.string().max(200).optional(),
  call: z.string().max(200).optional(),
  status: z.number().int().min(0).max(599).optional(),
  /** The id the server gave the failed request (X-Request-Id): it ties this report to the server's own log lines. */
  requestId: z.string().max(64).optional(),
});

/**
 * The browser's own errors, written to the same log as the server's, so one place shows what broke on either side.
 * Public, because errors also happen before sign-in. It therefore trusts nothing: size-limited, rate-limited, and only written to the log.
 */
@Controller('client-logs')
export class ClientLogsController {
  private readonly log = new Logger('Browser');

  constructor(@Inject(RateLimiter) private readonly limiter: RateLimiter) {}

  @Post()
  @HttpCode(204)
  @Public()
  async report(@Body() body: unknown, @Req() req: ApiRequest): Promise<void> {
    if (!(await this.limiter.allow(`client-log|${req.ip}`, MAX_PER_MINUTE, 60_000))) return; // dropped quietly: nobody is waiting for an answer
    const r = parse(Report, body);
    const where = [r.page && `page=${r.page}`, r.call && `call=${r.call}`, r.status !== undefined && `status=${r.status}`, r.requestId && `request=${r.requestId}`].filter(Boolean).join(' ');
    const line = `${r.kind}: ${r.message}${where ? ` (${where})` : ''} agent=${String(req.headers['user-agent'] ?? '-').slice(0, 120)}`;
    if (r.kind === 'api') this.log.warn(line);
    else this.log.error(line, r.stack);
  }
}
