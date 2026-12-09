// The API without a listening port, for hosting that hands each request to a function (see docs/vercel-demo.md).
import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.ts';
import { configureApp } from './bootstrap.ts';
import { createLogger } from './common/logging.ts';
import { loadConfig } from './config/env.ts';

export type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

export async function createServerlessHandler(): Promise<RequestHandler> {
  const config = loadConfig(); // fail fast, naming what is missing
  // Starting up writes about 200 lines (one per route) on every cold start of the function. Only problems are kept while it starts.
  const app = await NestFactory.create(AppModule, { abortOnError: false, logger: createLogger({ ...config.logging, level: 'warn' }) });
  configureApp(app);
  await app.init();
  app.useLogger(createLogger(config.logging)); // from here on: the configured level, so every request is logged
  return app.getHttpAdapter().getInstance() as RequestHandler;
}
