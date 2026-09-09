import { Module } from '@nestjs/common';

import { SmsModule } from '../../core/sms/sms.module';
import { DelinquencyService } from './delinquency.service';
import { ParkingReportsService } from './parking-reports.service';
import { ReceivablesService } from './receivables.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

// SmsModule is imported for the gateway's configured flag alone — the
// delinquency report hides its send action when SMS is switched off.
@Module({
  imports: [SmsModule],
  controllers: [ReportsController],
  providers: [ReportsService, ReceivablesService, DelinquencyService, ParkingReportsService],
})
export class ReportsModule {}
