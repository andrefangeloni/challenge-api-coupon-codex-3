import { parentPort, workerData } from 'node:worker_threads';
import { buildApp } from '../../src/app.js';

const { dbPath, userId, gate } = workerData as {
  dbPath: string;
  userId: string;
  gate: Int32Array;
};

async function redeem() {
  const app = buildApp({ dbPath });
  try {
    await app.ready();
    // Os dois servidores precisam estar prontos, cada um com sua conexão SQLite.
    if (Atomics.add(gate, 0, 1) === 0) {
      if (Atomics.wait(gate, 0, 1, 10_000) === 'timed-out') {
        throw new Error('O segundo servidor não chegou à barreira de sincronização');
      }
    } else {
      Atomics.notify(gate, 0);
    }

    const response = await app.inject({
      method: 'POST',
      url: '/redemptions',
      payload: { userId, codes: ['ULTIMO'], totalCents: 1000 },
    });
    return { statusCode: response.statusCode, error: response.json().error };
  } finally {
    await app.close();
  }
}

parentPort!.postMessage(await redeem());
