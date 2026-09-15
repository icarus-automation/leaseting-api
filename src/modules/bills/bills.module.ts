import { Module } from '@nestjs/common';

import { AiModule } from '../../core/ai/ai.module';
import { SmsModule } from '../../core/sms/sms.module';
import { LateFeesModule } from '../late-fees/late-fees.module';
import { BillsController } from './bills.controller';
import { BillsService } from './bills.service';
import { PaymentRemindersService } from './payment-reminders.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { RentBillingService } from './rent-billing.service';
import { UtilityRunsService } from './utility-runs.service';

@Module({
  imports: [SmsModule, AiModule, LateFeesModule],
  controllers: [BillsController, PaymentsController],
  providers: [BillsService, PaymentsService, RentBillingService, PaymentRemindersService, UtilityRunsService],
})
export class BillsModule {}
