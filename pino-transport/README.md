# pino-clickhouse-transport

Pino worker transport that ships logs to the log-platform backend as
NDJSON. Runs on Pino's worker thread, so batching and HTTP never block
your app's main event loop.

## Usage in any Fastify app

```ts
import Fastify from 'fastify';

const app = Fastify({
  logger: {
    level: 'info',
    transport: {
      target: 'pino-clickhouse-transport',
      options: {
        url: process.env.LOG_PLATFORM_URL,
        apiKey: process.env…_KEY,
        serviceName: 'orders-api',
        environment: process.env.NODE_ENV,
      },
    },
  },
});
```

## Options

| Option            | Default               | Meaning                                        |
|-------------------|-----------------------|------------------------------------------------|
| `url`             | `http://localhost:3000` | Backend base URL (POSTs go to `${url}/api/logs`) |
| `apiKey`          | —                     | Sent as `X-API-Key` header                     |
| `serviceName`     | —                     | Stamps `service.name` on every line (overrides pino `name`) |
| `environment`     | —                     | Stamps `service.environment` when absent       |
| `batchSize`       | `25`                  | Lines per POST                                 |
| `flushIntervalMs` | `1000`                | Max age of a partial batch                     |

## Local linking (monorepo / POC)

```bash
npm install file:../pino-transport   # or: npm link pino-clickhouse-transport
```

## Verify

```bash
npm test   # builds, then runs test/smoke.mjs against a local HTTP sink
```

Failure behaviour (POC): if the backend is unreachable the batch is dropped
with a warning on stderr — logs are best-effort and must never crash or
back-pressure the host app. A retry queue is listed as a follow-up in
`../notes.md` (appendix).
