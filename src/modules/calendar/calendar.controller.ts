import { Controller, Get, Query } from '@nestjs/common';

import { RequirePermission } from '../../core/auth/require-permission.decorator';
import { CalendarService } from './calendar.service';
import { CalendarQueryDTO } from './dto/calendar-query.dto';

@Controller('calendar')
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('events')
  @RequirePermission('leases:view', 'bills:view')
  getEvents(@Query() query: CalendarQueryDTO) {
    return this.calendar.getEvents(query);
  }

  @Get('properties')
  @RequirePermission('leases:view', 'bills:view')
  getProperties() {
    return this.calendar.getProperties();
  }
}
