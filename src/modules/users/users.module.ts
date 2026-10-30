import { Module } from '@nestjs/common';
import { AccessModule } from '../../core/auth/access.module';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';

@Module({
  imports: [AccessModule],
  controllers: [UsersController],
  providers: [UsersService],
  exports: [UsersService],
})
export class UsersModule {}
