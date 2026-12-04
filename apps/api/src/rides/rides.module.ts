import { Module } from '@nestjs/common';
import { HorsesModule } from '../horses/horses.module.ts';
import { ScheduleModule } from '../schedule/schedule.module.ts';
import { BookingsModule } from '../bookings/bookings.module.ts';
import { SlotsService } from './slots.service.ts';
import { GenerateService } from './generate.service.ts';
import { RidesController } from './rides.controller.ts';
import { RidesService } from './rides.service.ts';
import { PaymentsModule } from '../payments/payments.module.ts';

@Module({ imports: [ScheduleModule, HorsesModule, BookingsModule, PaymentsModule], controllers: [RidesController], providers: [GenerateService, RidesService, SlotsService] })
export class RidesModule {}
