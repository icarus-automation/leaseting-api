import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { ValidationError, validate } from 'class-validator';

import {
  DisableLateFeesDTO,
  EnableLateFeesDTO,
  FixedLateFeeDTO,
  PercentLateFeeDTO,
  UpdateLateFeeRuleDTO,
} from './dto/update-late-fee-rule.dto';

@Injectable()
export class ParseLateFeeRuleBodyPipe implements PipeTransform<unknown, Promise<UpdateLateFeeRuleDTO>> {
  async transform(value: unknown): Promise<UpdateLateFeeRuleDTO> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('Invalid request body');
    }

    const body = value as Record<string, unknown>;
    if (body.mode === 'OFF') {
      return this.validateAs(DisableLateFeesDTO, body);
    }
    if (body.mode !== 'ON') {
      throw new BadRequestException('mode must be ON or OFF');
    }

    const fee = body.fee;
    if (fee === null || typeof fee !== 'object' || Array.isArray(fee)) {
      throw new BadRequestException('Pick a fixed amount or a percentage.');
    }

    const kind = (fee as Record<string, unknown>).kind;
    const parsedFee =
      kind === 'FIXED'
        ? await this.validateAs(FixedLateFeeDTO, fee)
        : kind === 'PERCENT'
          ? await this.validateAs(PercentLateFeeDTO, fee)
          : null;
    if (!parsedFee) {
      throw new BadRequestException('Pick a fixed amount or a percentage.');
    }

    return this.validateAs(EnableLateFeesDTO, { ...body, fee: parsedFee });
  }

  private async validateAs<T extends object>(cls: new () => T, value: object): Promise<T> {
    const instance = plainToInstance(cls, value);
    const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) throw new BadRequestException(firstConstraint(errors));
    return instance;
  }
}

function firstConstraint(errors: ValidationError[]): string {
  const error = errors[0];
  if (!error) return 'Invalid request body';
  if (error.constraints) return Object.values(error.constraints)[0] ?? 'Invalid request body';
  if (error.children && error.children.length > 0) return firstConstraint(error.children);
  return 'Invalid request body';
}
