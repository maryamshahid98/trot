import { Body, Controller, Delete, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { CurrentUser, Roles, SelfService } from '../auth/decorators.ts';
import type { AuthUser } from '../auth/decorators.ts';
import { ROLE } from '../config/constants.ts';
import type { ApiRequest } from '../common/http.ts';
import { DocumentsService, WaiversService } from './documents.service.ts';
import { RidersService } from './riders.service.ts';

const STAFF = [ROLE.RECEPTION, ROLE.MANAGER, ROLE.OWNER] as const;
const FAMILY_AND_STAFF = [ROLE.CUSTOMER, ...STAFF] as const;

@Controller('riders')
export class RidersController {
  constructor(
    @Inject(RidersService) private readonly riders: RidersService,
    @Inject(DocumentsService) private readonly docs: DocumentsService,
  ) {}

  @SelfService() @Post() @Roles(...FAMILY_AND_STAFF)
  create(@Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.create(body, user); }

  @Post('families') @Roles(...STAFF)
  createFamily(@Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.createFamily(body, user); }

  @Post(':id/login') @Roles(...STAFF)
  setLogin(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.setLogin(id, body, user); }

  @Post(':id/login-email') @Roles(...STAFF)
  sendLoginEmail(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.sendLoginEmail(id, body, user); }

  @Patch(':id/account') @Roles(...STAFF)
  saveAccount(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.saveAccount(id, body, user); }

  /** Declared before ':id' so "mine" is never read as an id. */
  @Get('mine') @Roles(ROLE.CUSTOMER)
  mine(@CurrentUser() user: AuthUser) { return this.riders.mine(user); }

  /** A coach sees only the riders booked into their own classes: names and levels, never medical details. */
  @Get() @Roles(ROLE.COACH, ...STAFF)
  list(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.riders.list(query, user); }

  /** Declared before ':id' too. Contacts of whole families: for the desk, not for coaches. */
  @Get('directory') @Roles(...STAFF)
  directory(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.riders.directory(query, user); }

  @Get(':id/history') @Roles(...FAMILY_AND_STAFF)
  history(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.riders.history(id, user); }

  @Get(':id') @Roles(...FAMILY_AND_STAFF)
  get(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.riders.get(id, user); }

  @Patch(':id') @Roles(...FAMILY_AND_STAFF)
  update(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.update(id, body, user); }

  @Get(':id/level-preview') @Roles(ROLE.MANAGER, ROLE.OWNER)
  levelPreview(@Param('id') id: string, @Query() query: unknown, @CurrentUser() user: AuthUser) { return this.riders.previewLevel(id, query, user); }

  @Post(':id/level') @Roles(ROLE.MANAGER, ROLE.OWNER)
  level(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.setLevel(id, body, user); }

  @Post(':id/status') @Roles(...STAFF)
  status(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.setStatus(id, body, user); }

  @Get(':id/guardians') @Roles(...STAFF)
  guardians(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.riders.guardians(id, user); }

  @Post(':id/guardians') @Roles(...STAFF)
  addGuardian(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.addGuardian(id, body, user); }

  @Patch(':id/guardians/:accountId') @Roles(...STAFF)
  updateGuardian(@Param('id') id: string, @Param('accountId') accountId: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.riders.updateGuardian(id, accountId, body, user); }

  @Delete(':id/guardians/:accountId') @Roles(...STAFF)
  removeGuardian(@Param('id') id: string, @Param('accountId') accountId: string, @CurrentUser() user: AuthUser) { return this.riders.removeGuardian(id, accountId, user); }

  @Get(':id/documents') @Roles(...FAMILY_AND_STAFF)
  documents(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.docs.list(id, user); }

  @Post(':id/documents') @Roles(...FAMILY_AND_STAFF)
  submit(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.docs.submit(id, body, user); }
}

@Controller('documents')
export class DocumentsController {
  constructor(@Inject(DocumentsService) private readonly docs: DocumentsService) {}

  /** The file's bytes as the request body (Content-Type: application/pdf, image/jpeg or image/png). Optional header X-File-Name. */
  @Put(':id/file') @Roles(...FAMILY_AND_STAFF)
  attach(@Param('id') id: string, @Req() req: ApiRequest, @CurrentUser() user: AuthUser) {
    return this.docs.attachFile(id, req.body, req.headers['content-type'], req.headers['x-file-name'] as string | undefined, user);
  }

  /** Downloads the file. Reception, managers, owners and the rider's own family only; every viewing is logged. */
  @Get(':id/file') @Roles(...FAMILY_AND_STAFF)
  file(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.docs.readFile(id, user); }

  @Post(':id/verify') @Roles(...STAFF)
  verify(@Param('id') id: string, @CurrentUser() user: AuthUser) { return this.docs.verify(id, user); }

  @Post(':id/reject') @Roles(...STAFF)
  reject(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthUser) { return this.docs.reject(id, body, user); }
}

@Controller('waiver-versions')
export class WaiversController {
  constructor(@Inject(WaiversService) private readonly waivers: WaiversService) {}
  /** Families read the waiver they are asked to accept. */
  @Get() @Roles(...FAMILY_AND_STAFF)
  list(@Query() query: unknown, @CurrentUser() user: AuthUser) { return this.waivers.list(query, user); }
  @Post() @Roles(ROLE.MANAGER, ROLE.OWNER)
  publish(@Body() body: unknown, @CurrentUser() user: AuthUser) { return this.waivers.publish(body, user); }
}
