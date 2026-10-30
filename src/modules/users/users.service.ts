import { Injectable } from '@nestjs/common';
import { User } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** People with a membership in `organizationId`, whatever its role or status. Never anyone else. */
  async getAllUsers(organizationId: string): Promise<User[]> {
    return this.prisma.user.findMany({ where: { members: { some: { organizationId } } } });
  }

  async findUserById(id: string, organizationId: string): Promise<User | null> {
    return this.prisma.user.findFirst({ where: { id, members: { some: { organizationId } } } });
  }
}
