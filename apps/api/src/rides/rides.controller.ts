import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser, Roles } from '../auth/decorators.ts';
import type { AuthUser } from '../auth/decorators.ts';
import { ROLE } from '../config/constants.ts';
import { RidesService } from './rides.service.ts';
import { GenerateService } from './generate.service.ts';
import { SlotsService } from './slots.service.ts';

const MANAGERS = [ROLE.MANAGER, ROLE.OWNER] as const;
const SCHEDULERS = [ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER] as const;
/** Everyone signed in may read the ride list. Customers only see rides that are on sale. */
const READERS = [ROLE.CUSTOMER, ROLE.COACH, ROLE.STABLE_HAND, ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER] as const;

@Controller()
export class RidesController {
  constructor(
    @Inject(GenerateService) private readonly generator: GenerateService,
    @Inject(RidesService) private readonly svc: RidesService,
    @Inject(SlotsService) private readonly slots: SlotsService,
  ) {}

  // ----- open slots: the club opens times, and the ride type is chosen when booking -----
  @Get('slots') @Roles(...READERS)
  listSlots(@Query() q: unknown, @CurrentUser() u: AuthUser) { return this.slots.list(q, u); }

  /** The dashboard calendar: every arena and outdoor place, and the times nobody has booked. */
  @Get('calendar') @Roles(ROLE.COACH, ...MANAGERS)
  calendar(@Query() q: unknown, @CurrentUser() u: AuthUser) { return this.slots.calendar(q, u); }

  @Get('calendar/filled') @Roles(...MANAGERS)
  filled(@Query() q: unknown, @CurrentUser() u: AuthUser) { return this.slots.filled(q, u); }

  /** Free times, worked out as asked. */
  @Get('availability') @Roles(...READERS)
  availability(@Query() q: unknown, @CurrentUser() u: AuthUser) { return this.slots.availability(q, u); }

  @Post('slots') @Roles(...SCHEDULERS)
  openSlots(@Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.open(b, u); }

  @Post('slots/bookings') @Roles(ROLE.CUSTOMER, ...SCHEDULERS)
  bookSlots(@Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.bookMany(b, u); }

  @Post('slots/:id/bookings') @Roles(ROLE.CUSTOMER, ...SCHEDULERS)
  bookSlot(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.book(id, b, u); }

  // An arena's timings, and the slots made from them.
  @Post('arenas/:id/slot-schedule') @Roles(ROLE.MANAGER, ROLE.OWNER)
  slotSchedule(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.schedule(id, b, u); }

  // An outdoor ride's opening times.
  @Post('ride-types/:id/slot-schedule') @Roles(ROLE.MANAGER, ROLE.OWNER)
  outdoorSchedule(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.outdoorSchedule(id, b, u); }

  @Patch('slots/:id') @Roles(...SCHEDULERS)
  changeSlot(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.change(id, b, u); }

  // Cancelling riders' bookings is for managers, as for cancelling a ride.
  @Post('slots/:id/cancel') @Roles(ROLE.MANAGER, ROLE.OWNER)
  cancelSlot(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.cancel(id, b, u); }

  @Post('slots/:id/moves') @Roles(ROLE.CUSTOMER, ...SCHEDULERS)
  moveIntoSlot(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.slots.moveIn(id, b, u); }

  @Delete('slots/:id') @Roles(...SCHEDULERS)
  closeSlot(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.slots.close(id, u); }

  // ----- the ride catalogue -----
  @Get('ride-types') @Roles(...READERS)
  list(@Query() q: unknown, @CurrentUser() u: AuthUser) { return this.svc.list(q, u); }

  @Post('ride-types') @Roles(...MANAGERS)
  create(@Body() b: unknown, @CurrentUser() u: AuthUser) { return this.svc.create(b, u); }

  @Get('ride-types/:id') @Roles(...READERS)
  get(@Param('id') id: string, @CurrentUser() u: AuthUser) { return this.svc.get(id, u); }

  @Patch('ride-types/:id') @Roles(...MANAGERS)
  update(@Param('id') id: string, @Body() b: unknown, @CurrentUser() u: AuthUser) { return this.svc.update(id, b, u); }

  // ----- putting a ride on the schedule. Booking, paying, check-in and cancelling use the normal booking and schedule endpoints. -----

  /** Fills an arena or route with classes and rides for a range of dates. */
  @Post('schedule/generate') @Roles(...SCHEDULERS)
  generate(@Body() b: unknown, @CurrentUser() u: AuthUser) { return this.generator.generate(b, u); }

  /** One session at a chosen time, with a horse. */
  @Post('schedule/session') @Roles(...SCHEDULERS)
  session(@Body() b: unknown, @CurrentUser() u: AuthUser) { return this.generator.one(b, u); }

  @Post('rides') @Roles(...SCHEDULERS)
  schedule(@Body() b: unknown, @CurrentUser() u: AuthUser) { return this.svc.schedule(b, u); }
}
