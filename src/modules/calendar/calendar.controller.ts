import { Controller, Get, Query } from '@nestjs/common';
import { OrgRoles } from '@thallesp/nestjs-better-auth';

import { CalendarService } from './calendar.service';
import { CalendarQueryDTO } from './dto/calendar-query.dto';

@Controller('calendar')
@OrgRoles(['owner', 'admin', 'member'])
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('events')
  getEvents(@Query() query: CalendarQueryDTO) {
    return this.calendar.getEvents(query);
  }

  @Get('properties')
  getProperties() {
    return this.calendar.getProperties();
  }
}
