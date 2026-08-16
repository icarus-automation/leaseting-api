import { Module } from '@nestjs/common';

import { SmsModule } from '../../core/sms/sms.module';
import { SoaController } from './soa.controller';
import { SoaService } from './soa.service';

@Module({
  imports: [SmsModule],
  controllers: [SoaController],
  providers: [SoaService],
})
export class SoaModule {}
