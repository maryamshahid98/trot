import { Module } from '@nestjs/common';
import { AttendanceService } from './attendance.service.ts';
import { BookingsController, ClassLifecycleController, WaitlistController } from './bookings.controller.ts';
import { BookingsService } from './bookings.service.ts';
import { ReviewService } from './review.service.ts';
import { ChangesService } from './changes.service.ts';
import { SeriesService } from './series.service.ts';
import { WaitlistService } from './waitlist.service.ts';

@Module({
  controllers: [BookingsController, WaitlistController, ClassLifecycleController],
  providers: [BookingsService, SeriesService, ChangesService, ReviewService, WaitlistService, AttendanceService],
})
export class BookingsModule {}
