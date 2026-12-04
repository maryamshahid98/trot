import { Module } from '@nestjs/common';
import { InvoicesController, RiderAccountController } from './invoices.controller.ts';
import { InvoicesService } from './invoices.service.ts';
import { MoneyDueService } from './money-due.service.ts';
import { PackagesService } from './packages.service.ts';
import { PaymentsController } from './payments.controller.ts';
import { PaymentsService } from './payments.service.ts';

@Module({ controllers: [PaymentsController, InvoicesController, RiderAccountController], providers: [MoneyDueService, PackagesService, PaymentsService, InvoicesService], exports: [PackagesService] })
export class PaymentsModule {}
