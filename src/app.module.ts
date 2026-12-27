import { Module, ValidationPipe } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard } from '@nestjs/throttler';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AuthModule } from '@thallesp/nestjs-better-auth';
import { AccessModule } from './core/auth/access.module';
import { AudienceModule } from './core/auth/audience.module';

import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptors';
import { RateLimitModule } from './core/security/rate-limit.module';
import { HealthModule } from './core/health/health.module';
import { auth } from './core/auth/auth';

import { PrismaModule } from './core/database/prisma.module';
import { MediaModule } from './core/media/media.module';
import { StorageModule } from './core/storage/storage.module';
import { AnnouncementsModule } from './modules/announcements/announcements.module';
import { AuditEventsModule } from './modules/audit-events/audit-events.module';
import { BillsModule } from './modules/bills/bills.module';
import { DepositsModule } from './modules/deposits/deposits.module';
import { CalendarModule } from './modules/calendar/calendar.module';
import { ChargeItemsModule } from './modules/charge-items/charge-items.module';
import { InternalModule } from './modules/internal/internal.module';
import { KitModule } from './modules/kit/kit.module';
import { MorningBriefsModule } from './modules/morning-briefs/morning-briefs.module';
import { LateFeesModule } from './modules/late-fees/late-fees.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { LeasesModule } from './modules/leases/leases.module';
import { OwnershipsModule } from './modules/ownerships/ownerships.module';
import { MaintenanceRequestsModule } from './modules/maintenance-requests/maintenance-requests.module';
import { MembersModule } from './modules/members/members.module';
import { OnboardingsModule } from './modules/onboardings/onboardings.module';
import { ParkingAttendantsModule } from './modules/parking-attendants/parking-attendants.module';
import { ParkingCatalogModule } from './modules/parking-catalog/parking-catalog.module';
import { ParkingOperationsModule } from './modules/parking-operations/parking-operations.module';
import { ParkingOverviewModule } from './modules/parking-overview/parking-overview.module';
import { ParkingPassesModule } from './modules/parking-passes/parking-passes.module';
import { ParkingRulesModule } from './modules/parking-rules/parking-rules.module';
import { ParkingTerminalsModule } from './modules/parking-terminals/parking-terminals.module';
import { PaymentDestinationsModule } from './modules/payment-destinations/payment-destinations.module';
import { PaymentSubmissionsModule } from './modules/payment-submissions/payment-submissions.module';
import { PortalModule } from './modules/portal/portal.module';
import { PrivacyModule } from './modules/privacy/privacy.module';
import { PropertiesModule } from './modules/properties/properties.module';
import { PropertyTypesModule } from './modules/property-types/property-types.module';
import { RatePlansModule } from './modules/rate-plans/rate-plans.module';
import { ReportsModule } from './modules/reports/reports.module';
import { RolesModule } from './modules/roles/roles.module';
import { SoaModule } from './modules/soa/soa.module';
import { ResidentsModule } from './modules/residents/residents.module';
import { UsersModule } from './modules/users/users.module';
import { VehicleTypesModule } from './modules/vehicle-types/vehicle-types.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    RateLimitModule,
    HealthModule,
    PrismaModule,
    MediaModule,
    StorageModule,
    AuthModule.forRoot({ auth }),
    // Must come after AuthModule: see AudienceModule for why the order matters.
    AudienceModule,
    // Must come after AudienceModule: PermissionGuard runs once audiences are settled.
    AccessModule,
    UsersModule,
    MembersModule,
    RolesModule,
    AuditEventsModule,
    InternalModule,
    PropertiesModule,
    PropertyTypesModule,
    ChargeItemsModule,
    VehicleTypesModule,
    RatePlansModule,
    ParkingRulesModule,
    ParkingTerminalsModule,
    ParkingCatalogModule,
    ParkingOperationsModule,
    ParkingOverviewModule,
    ParkingPassesModule,
    ParkingAttendantsModule,
    ResidentsModule,
    LeasesModule,
    OwnershipsModule,
    BillsModule,
    DepositsModule,
    LateFeesModule,
    OrganizationModule,
    CalendarModule,
    SoaModule,
    OnboardingsModule,
    PaymentDestinationsModule,
    PaymentSubmissionsModule,
    MaintenanceRequestsModule,
    AnnouncementsModule,
    PrivacyModule,
    PortalModule,
    ReportsModule,
    KitModule,
    MorningBriefsModule,
  ],
  providers: [
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    },
    {
      provide: APP_FILTER,
      useClass: HttpExceptionFilter,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseInterceptor,
    },
  ],
})
export class AppModule {}
