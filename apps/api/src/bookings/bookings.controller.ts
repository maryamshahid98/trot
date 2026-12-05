import { Body, Controller, Get, Header, Inject, Param, Post, Put, Query } from '@nestjs/common';
import { CurrentUser, Roles, SelfService } from '../auth/decorators.ts';
import type { AuthUser } from '../auth/decorators.ts';
import { ROLE } from '../config/constants.ts';
import { AttendanceService } from './attendance.service.ts';
import { BookingsService } from './bookings.service.ts';
import { ReviewService } from './review.service.ts';
import { ChangesService } from './changes.service.ts';
import { SeriesService } from './series.service.ts';
import { WaitlistService } from './waitlist.service.ts';

const STAFF = [ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER] as const;
const FAMILY_AND_STAFF = [ROLE.CUSTOMER, ...STAFF] as const;
const RUNNERS = [ROLE.COACH, ...STAFF] as const; // people who run a class

@Controller('bookings')
export class BookingsController {
  constructor(
    @Inject(BookingsService) private readonly svc: BookingsService,
    @Inject(AttendanceService) private readonly attendance: AttendanceService,
    @Inject(SeriesService) private readonly series: SeriesService,
    @Inject(ChangesService) private readonly changes: ChangesService,
    @Inject(ReviewService) private readonly reviews: ReviewService,
  ) {}

  /** Places held while a rider's papers are checked. */
  @Get('reviews') @Roles(...STAFF)
  reviewList(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.reviews.list(query, user); }

  @Post(':id/review') @Roles(...STAFF)
  review(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.reviews.decide(id, body, user); }

  /** Weekly bookings: look first, then book the chosen dates. */
  @SelfService() @Post('series/preview') @Roles(...FAMILY_AND_STAFF)
  previewSeries(@Body() body: unknown, @CurrentUser() user: AuthUser) { return this.series.preview(body, user); }

  @SelfService() @Post('series') @Roles(...FAMILY_AND_STAFF)
  createSeries(@Body() body: unknown, @CurrentUser() user: AuthUser) { return this.series.create(body, user); }

  @Get('calendar.ics') @Roles(...FAMILY_AND_STAFF)
  @Header('Content-Type', 'text/calendar; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="bookings.ics"')
  calendar(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.svc.calendar(query, user); }

  @SelfService() @Post() @Roles(...FAMILY_AND_STAFF)
  create(@Body() body: unknown, @CurrentUser() user: AuthUser) { return this.svc.create(body, user); }

  @Post(':id/cancel') @Roles(...FAMILY_AND_STAFF)
  cancel(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.changes.cancel(id, body, user); }

  /** Moving a booking to another date or time: look first, then do it. */
  @Post(':id/reschedule/preview') @Roles(...FAMILY_AND_STAFF)
  reschedulePreview(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.changes.reschedule(id, body, user, false); }

  @Post(':id/reschedule') @Roles(...FAMILY_AND_STAFF)
  reschedule(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.changes.reschedule(id, body, user, true); }

  @Get('series/:seriesId') @Roles(...FAMILY_AND_STAFF)
  seriesDates(@Param('seriesId') id: string, @CurrentUser() user: AuthUser) { return this.changes.series(id, user); }

  @Get(':id/cancel-preview') @Roles(...STAFF)
  preview(@Param('id') id: string, @Query() query: unknown, @CurrentUser() user: AuthUser) { return this.svc.cancelPreview(id, query, user); }

  @Post(':id/check-in') @Roles(...RUNNERS)
  checkIn(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.attendance.checkIn(id, user); }

  @Put(':id/record') @Roles(...RUNNERS)
  record(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.attendance.record(id, body, user); }

  @Post(':id/attendance') @Roles(...RUNNERS)
  mark(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.attendance.attendance(id, body, user); }

  @Post(':id/mark') @Roles(...RUNNERS)
  markAttendance(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.attendance.mark(id, body, user); }

  @Post(':id/no-show') @Roles(...RUNNERS)
  noShow(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.attendance.noShow(id, user); }

  /** Declared before any `:id` GET so "mine" is never read as an id. */
  @Get('mine') @Roles(ROLE.CUSTOMER)
  mine(@CurrentUser() user: AuthUser) { return this.svc.mine(user); }

  @Get('register') @Roles(...STAFF)
  register(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.svc.register(query, user); }

  @Get() @Roles(...RUNNERS)
  roster(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.svc.roster(query, user); }
}

@Controller('waitlist')
export class WaitlistController {
  constructor(@Inject(WaitlistService) private readonly svc: WaitlistService) {}

  @SelfService() @Post(':id/accept') @Roles(...FAMILY_AND_STAFF)
  accept(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.svc.accept(id, body, user); }

  @Post(':id/leave') @Roles(...FAMILY_AND_STAFF)
  leave(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.svc.leave(id, user); }
}

/** Class lifecycle. These routes live beside the schedule but are about running a class, so they sit with attendance. */
@Controller('schedule')
export class ClassLifecycleController {
  constructor(
    @Inject(AttendanceService) private readonly attendance: AttendanceService,
    @Inject(WaitlistService) private readonly waitlist: WaitlistService,
  ) {}

  @Post(':id/complete') @Roles(...RUNNERS)
  complete(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.attendance.completeClass(id, body, user); }

  @Post(':id/cancel') @Roles(ROLE.MANAGER, ROLE.OWNER)
  cancel(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.attendance.cancelClass(id, body, user); }

  @Post('series/:seriesId/cancel') @Roles(ROLE.MANAGER, ROLE.OWNER)
  cancelSeries(@Param('seriesId') seriesId: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.attendance.cancelSeries(seriesId, body, user); }

  @Post(':id/waitlist/refresh') @Roles(...STAFF)
  refresh(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.waitlist.refresh(id, user); }
}
