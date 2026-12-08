import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Public } from '../auth/decorators.ts';
import { SkipRateLimit } from '../common/general-rate-limit.guard.ts';
import { DbService } from '../db/db.service.ts';

@Controller('health')
export class HealthController {
  constructor(@Inject(DbService) private readonly db: DbService) {}

  @Get()
  @Public()
  @SkipRateLimit()
  async check() {
    try {
      await this.db.query('SELECT 1');
    } catch {
      throw new ServiceUnavailableException({ status: 'error' });
    }
    // Public on purpose (load balancers call it), so it says only up or down: no schema version, no hints.
    return { status: 'ok' };
  }
}
