import { HorseLevelsService } from './horse-levels.service.ts';
import { Module } from '@nestjs/common';
import { AssignmentsService } from './assignments.service.ts';
import { ClassHorsesController, HorseLevelsController, HorsesController } from './horses.controller.ts';
import { HorsesService } from './horses.service.ts';

@Module({ controllers: [HorsesController, ClassHorsesController, HorseLevelsController], providers: [HorsesService, AssignmentsService, HorseLevelsService], exports: [AssignmentsService] })
export class HorsesModule {}
