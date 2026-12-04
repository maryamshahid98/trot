import { Module } from '@nestjs/common';
import { HorsesModule } from '../horses/horses.module.ts';
import { AttendanceService } from './attendance.service.ts';
import { BookingsController, ClassLifecycleController, WaitlistController } from './bookings.controller.ts';
import { BookingsService } from './bookings.service.ts';
import { ReviewService } from './review.service.ts';
import { ChangesService } from './changes.service.ts';
import { SeriesService } from './series.service.ts';
import { WaitlistService } from './waitlist.service.ts';

@Module({
  imports: [HorsesModule],
  controllers: [BookingsController, WaitlistController, ClassLifecycleController],
  providers: [BookingsService, SeriesService, ChangesService, ReviewService, WaitlistService, AttendanceService],
  exports: [BookingsService, ChangesService, AttendanceService],
})
export class BookingsModule {}
