import { Module } from '@nestjs/common';
import { HorsesModule } from '../horses/horses.module.ts';
import { ScheduleModule } from '../schedule/schedule.module.ts';
import { GenerateService } from './generate.service.ts';
import { RidesController } from './rides.controller.ts';
import { ClassTypesService } from './class-types.service.ts';
import { RidesService } from './rides.service.ts';

@Module({ imports: [ScheduleModule, HorsesModule], controllers: [RidesController], providers: [ClassTypesService, GenerateService, RidesService] })
export class RidesModule {}
