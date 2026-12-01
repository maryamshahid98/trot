import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { mergeMap } from 'rxjs';
import { errorMessage } from '../common/errors.ts';
import type { ApiRequest } from '../common/http.ts';
import { APP_CONFIG } from '../config/env.ts';
import type { AppConfig } from '../config/env.ts';
import { NotificationsService } from './notifications.service.ts';

type KeepAlive = (work: Promise<unknown>) => void;

/** Vercel's way to let work finish after the answer has gone (what its waitUntil helper uses). Undefined anywhere else. */
function platformWaitUntil(): KeepAlive | undefined {
  const holder = (globalThis as Record<symbol, unknown>)[Symbol.for('@vercel/request-context')] as { get?: () => { waitUntil?: KeepAlive } | undefined } | undefined;
  return holder?.get?.()?.waitUntil;
}

/**
 * Sends the messages a request has just queued, straight away: a sign-in code is useless if it waits for the next background
 * run (which on some hosting is once a day). Anything that fails stays queued, and the background job retries it.
 */
@Injectable()
export class SendNowInterceptor implements NestInterceptor {
  private readonly log = new Logger(SendNowInterceptor.name);

  constructor(
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const method = context.switchToHttp().getRequest<ApiRequest>().method;
    if (method === 'GET' || method === 'HEAD') return next.handle();
    return next.handle().pipe(
      mergeMap(async (answer: unknown) => {
        if (this.config.notifications.immediate) await this.send();
        return answer;
      }),
    );
  }

  private async send(): Promise<void> {
    const work = this.notifications.dispatchFresh().catch((e: unknown) => this.log.warn(`Sending straight away failed: ${errorMessage(e)}`));
    const keepAlive = platformWaitUntil();
    if (keepAlive) keepAlive(work);
    // Where nothing runs between requests and the platform cannot be asked to wait, the answer waits instead.
    else if (this.config.jobs.intervalSeconds === 0) await work;
  }
}
