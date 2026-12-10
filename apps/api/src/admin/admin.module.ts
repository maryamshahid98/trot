import { Module } from '@nestjs/common';
import { AccountsController, ArenasController, DayCancelController, BranchesController, LeaveController, StaffController, OrganisationController, SkillLevelsController } from './admin.controller.ts';
import { AccountsService } from './accounts.service.ts';
import { ArenasService } from './arenas.service.ts';
import { BranchesService } from './branches.service.ts';
import { DayCancelService } from './day-cancel.service.ts';
import { StaffService } from './staff.service.ts';
import { LeaveService } from './leave.service.ts';
import { SkillLevelsService } from './skill-levels.service.ts';

@Module({
  controllers: [OrganisationController, AccountsController, BranchesController, ArenasController, DayCancelController, LeaveController, StaffController, SkillLevelsController],
  providers: [AccountsService, BranchesService, ArenasService, DayCancelService, LeaveService, StaffService, SkillLevelsService],
})
export class AdminModule {}
