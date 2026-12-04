import { createApp } from './app.js';
import { config } from '../../../packages/shared/src/config.js';
import { db } from '../../../packages/database/src/index.js';
import { logger } from '../../../packages/shared/src/logger.js';
const server = createApp().listen(config().PORT, () =>
  logger.info({ port: config().PORT }, 'API listening'),
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    server.close(() => {
      void db.$disconnect().then(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 15000).unref();
  });
