import { VersioningType } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { useBodyParsers } from './body-parsers';
import { corsFor } from './cors';
import { applyTrustProxy } from './http-topology';
import { createValidationPipe } from './pipes/validation.pipe';
import type { TypedConfigService } from './typed-config/typed-config.service';

/**
 * Everything main.ts puts around the routes, in its order. Shared with the
 * DB suite's app so its HTTP tests run the production middleware (#375).
 * Create the app with `bodyParser: false`.
 */
export function configureHttpApp(
    app: NestExpressApplication,
    config: TypedConfigService,
): void {
    app.use(helmet());

    // Validation only: request text is stored as typed, trimmed per field by
    // the DTOs (see createValidationPipe, issue #15).
    app.useGlobalPipes(createValidationPipe());

    app.use(cookieParser(config.get('COOKIE_SECRET')));
    app.enableVersioning({
        defaultVersion: '1',
        type: VersioningType.URI,
    });

    app.enableCors(
        corsFor(config.get('FRONTEND_URL'), config.get('LAN_ORIGIN')),
    );
    // After CORS, where Nest puts its own parsers: a refused body still
    // gets the CORS headers, so the client can read the error.
    useBodyParsers(app);

    // prod/stage trust their one cloud proxy hop, single-pc its loopback
    // Caddy (#395); dev and test trust none (see trustProxySetting).
    applyTrustProxy(app, config.get('APP_ENV'));
}
