import { Module } from '@nestjs/common';
import { AccessModule } from '../../core/auth/access.module';
import { auth } from '../../core/auth/auth';
import { AccountPasswordService, PASSWORD_AUTH } from './account-password.service';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';

@Module({
  imports: [AccessModule],
  controllers: [UsersController],
  providers: [UsersService, AccountPasswordService, { provide: PASSWORD_AUTH, useValue: auth }],
  exports: [UsersService],
})
export class UsersModule {}
