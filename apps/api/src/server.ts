import { createApp } from './app.js';
import { config } from '../../../packages/shared/src/config.js';
import { db } from '../../../packages/database/src/index.js';
import { logger } from '../../../packages/shared/src/logger.js';
import { startTelemetry } from '../../../packages/shared/src/telemetry.js';
const stopTelemetry = startTelemetry('agentflow-api');
const server = createApp().listen(config().PORT, () =>
  logger.info({ port: config().PORT }, 'API listening'),
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    server.close(() => {
      void Promise.all([db.$disconnect(), stopTelemetry()]).then(() =>
        process.exit(0),
      );
    });
    setTimeout(() => process.exit(1), 15000).unref();
  });
