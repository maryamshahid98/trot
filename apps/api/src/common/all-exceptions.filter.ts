import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

/** Raised by the database itself, whichever screen the booking came from (see migration 0049). */
const SLOT_REFUSALS: Record<string, { code: string; message: string }> = {
  TR001: { code: 'SLOT_FULL', message: 'This slot is full.' },
  TR002: { code: 'NO_HORSE_FREE', message: 'No suitable horse is free at this time.' },
};

/**
 * One place that shapes every error. Expected errors keep their message. Anything unexpected becomes a
 * plain 500 with a request id: no stack trace, SQL or file path ever reaches the caller. The detail is logged.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const res = http.getResponse();
    const req = http.getRequest();
    const requestId: string = req?.id ?? randomUUID();

    let status = 500;
    let body: Record<string, unknown> = { message: 'Something went wrong on our side.' };

    const slot = SLOT_REFUSALS[(exception as { code?: string } | null)?.code ?? ''];
    if (slot) {
      status = 422;
      body = { message: slot.message, problems: [slot] };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const r = exception.getResponse();
      body = typeof r === 'string' ? { message: r } : { ...(r as Record<string, unknown>) };
      delete body.statusCode;
      // The default wording repeats the address as the host saw it (including internal rewrites). Say only what is needed.
      // Wording from the JSON parser ("Unexpected end of JSON input" and the like) says nothing a caller needs.
      if (status === 400 && !body.problems && typeof body.message === 'string' && /JSON/.test(body.message)) body = { message: 'The request body is not valid JSON.', error: 'Bad Request' };
      if (status === 404 && typeof body.message === 'string' && body.message.startsWith('Cannot ')) body = { message: 'Not found.', error: 'Not Found' };
    } else if (isClientError(exception)) {
      // Errors raised by the body parser (bad JSON, body too large).
      status = exception.status;
      body = { message: status === 413 ? 'The request body is too large.' : 'The request body is not valid.' };
      if (status === 400 && (exception as { type?: string }).type === 'entity.parse.failed') body = { message: 'The request body is not valid JSON.' };
    } else {
      this.log.error(`[${requestId}] unexpected error`, exception instanceof Error ? exception.stack : String(exception));
    }
    res.status(status).json({ statusCode: status, ...body, requestId });
  }
}

function isClientError(e: unknown): e is { status: number } {
  const status = typeof e === 'object' && e !== null ? (e as { status?: unknown }).status : undefined;
  return typeof status === 'number' && status >= 400 && status < 500;
}
