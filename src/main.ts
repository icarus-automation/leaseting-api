import { NestFactory } from '@nestjs/core';
import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';

import helmet from 'helmet';

import { AppModule } from './app.module';
import { env } from './core/config/env.config';

/**
 * Silences one specific pg deprecation, and only that one.
 *
 * `withTenantContext` (core/database/tenant-context.ts) issues the
 * `app.current_org_id` SET alongside the query it guards, so pg sometimes sees
 * two operations on one client and warns that this breaks in pg@9. It is
 * knowingly deferred rather than fixed: the failure mode is safe — an org id
 * that misses its connection makes RLS match *zero* rows, not the wrong ones,
 * so it fails closed — and unpicking it means reworking tenant isolation.
 *
 * REVISIT BEFORE UPGRADING pg TO 9.x: at that point this stops being a warning
 * and starts being a broken query path.
 */
type EmitWarning = (warning: string | Error, ...rest: unknown[]) => void;

function silenceKnownPgDeprecation(): void {
  const known = 'Calling client.query() when the client is already executing a query';
  // emitWarning is overloaded; collapsing it to one signature is what makes
  // the wrapper expressible, and everything it doesn't match is passed straight
  // through untouched.
  const original = process.emitWarning.bind(process) as EmitWarning;

  const filtered: EmitWarning = (warning, ...rest) => {
    const message = typeof warning === 'string' ? warning : warning.message;
    if (message.includes(known)) return;
    original(warning, ...rest);
  };

  process.emitWarning = filtered;
}

async function bootstrap() {
  silenceKnownPgDeprecation();

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });

  // In production a single reverse proxy (Caddy) sits in front, so the client
  // IP is the first entry of X-Forwarded-For. Without this every request looks
  // like it came from the proxy's container IP and the whole internet shares
  // one rate-limit bucket. One hop only — trusting the header outright would
  // let a caller spoof their way into a fresh bucket per request.
  app.set('trust proxy', 1);

  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  app.enableShutdownHooks();

  // CORP must allow cross-origin: media (<img>, canvas) is embedded from the
  // frontend origin; helmet's same-origin default blocks those loads.
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

  app.enableCors({
    origin: (origin, callback) => {
      if (!origin || env.CORS_ALLOWED_ORIGINS.includes(origin)) {
        callback(null, true);
        return;
      }
      // Expo web (`expo start`) uses 8081, then the next free port.
      if (
        env.NODE_ENV === 'development' &&
        /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
      ) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'expo-origin', 'Idempotency-Key'],
    credentials: true,
  });

  await app.listen(env.PORT, '0.0.0.0');
}
void bootstrap();
