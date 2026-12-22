import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { TypedConfigService } from './common/typed-config/typed-config.service';
import { Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { configureHttpApp } from './common/http-app';
import { listenHost } from './common/http-topology';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { isSinglePcEnv } from './common/typed-config/app-env';
import {
    assertDataVersion,
    awaitDatabaseReady,
} from './common/startup-readiness';
import {
    DATA_VERSION_COLLECTION,
    DATA_VERSION_ID,
    SINGLE_PC_DATA_VERSION,
} from '@grocery-pos/contracts';

async function bootstrap() {
    const logger = new Logger('Bootstrap');

    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
        bufferLogs: true,
        // Installed below by configureHttpApp, so a parser's error never
        // carries the request's headers or body into a response or log.
        bodyParser: false,
    });
    const config = app.get(TypedConfigService);

    configureHttpApp(app, config);

    app.enableShutdownHooks();

    // single-pc (#360): no traffic before the local replica set is a
    // writable primary and every index exists. Cloud startup is unchanged.
    if (isSinglePcEnv(config.get('APP_ENV'))) {
        const connection = app.get<Connection>(getConnectionToken());
        await awaitDatabaseReady(connection);
        // #364: never run against another release's data version.
        await assertDataVersion(
            connection,
            SINGLE_PC_DATA_VERSION,
            DATA_VERSION_COLLECTION,
            DATA_VERSION_ID,
        );
    }

    const port = config.get('PORT') ?? process.env.PORT;
    // single-pc listens on loopback only (#358); cloud keeps 0.0.0.0.
    const host = listenHost(config.get('APP_ENV'), config.get('HOST'));
    await app.listen(port, host);

    logger.log(
        `API running on ${host}:${port}, APP_ENV=${config.get('APP_ENV')}, NODE_ENV=${process.env.NODE_ENV ?? 'unset'}`,
    );
}

void bootstrap();
