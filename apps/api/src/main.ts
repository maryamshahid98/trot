import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.ts';
import { configureApp } from './bootstrap.ts';
import { createLogger } from './common/logging.ts';
import { APP_CONFIG, ConfigError, loadConfig } from './config/env.ts';
import type { AppConfig } from './config/env.ts';

async function bootstrap() {
  const config = loadConfig(); // fail fast, with a readable list of what is missing, before anything starts

  const app = await NestFactory.create(AppModule, { logger: createLogger(config.logging) });
  app.enableShutdownHooks(); // on SIGTERM / SIGINT, close the database pool and finish cleanly
  configureApp(app);
  const { port } = app.get<AppConfig>(APP_CONFIG);
  // Slow-connection ("slowloris") protection when the API is reached without a proxy in front: a client that never finishes its headers or its
  // body, or sits idle, is cut off instead of holding a connection for ever. Generous enough for a 5 MB upload on a slow phone connection.
  const server = app.getHttpServer();
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 5_000;
  server.connectionsCheckingInterval = 5_000;
  await app.listen(port);
  new Logger('Bootstrap').log(`Saddlio API listening on port ${port}`);
}

// A crash that nothing caught should say why before the process goes away.
// (Node already stops the process on both; these only add the reason to the log first.)
process.on('unhandledRejection', (e) => {
  new Logger('Process').fatal('Unhandled promise rejection, shutting down', e instanceof Error ? e.stack : String(e));
  process.exit(1);
});
process.on('uncaughtException', (e) => {
  new Logger('Process').fatal('Uncaught exception, shutting down', e.stack);
  process.exit(1);
});

bootstrap().catch((e) => {
  console.error(e instanceof ConfigError ? e.message : e);
  process.exit(1);
});
