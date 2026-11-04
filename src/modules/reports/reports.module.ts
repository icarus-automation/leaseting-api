import { Module } from '@nestjs/common';

import { SmsModule } from '../../core/sms/sms.module';
import { DelinquencyService } from './delinquency.service';
import { ParkingPassReportsService } from './parking-pass-reports.service';
import { ParkingReportsService } from './parking-reports.service';
import { ReceivablesService } from './receivables.service';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

@Module({
  imports: [SmsModule],
  controllers: [ReportsController],
  providers: [
    ReportsService,
    ReceivablesService,
    DelinquencyService,
    ParkingReportsService,
    ParkingPassReportsService,
  ],
})
export class ReportsModule {}
