import { buildApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error('PORT deve ser um inteiro entre 0 e 65535.');
}

const app = buildApp({ dbPath: process.env.DB_PATH ?? './coupons.sqlite', logger: true });

try {
  await app.listen({ port, host: '127.0.0.1' });
} catch (error) {
  await app.close();
  throw error;
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await app.close();
  });
}
