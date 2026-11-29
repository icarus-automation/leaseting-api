import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { AllowAnonymous } from '@thallesp/nestjs-better-auth';

import { SetPasswordDTO } from './dto/set-password.dto';
import { SetPasswordService } from './set-password.service';

@Controller('set-password')
export class SetPasswordController {
  constructor(private readonly setPasswordService: SetPasswordService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @AllowAnonymous()
  async setPassword(@Body() body: SetPasswordDTO): Promise<{ ok: true }> {
    return this.setPasswordService.setPassword(body.token, body.password);
  }
}
