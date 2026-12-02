// End-to-end smoke test: real pino logger -> worker transport -> local HTTP sink.
// Verifies NDJSON framing, X-API-Key header, and service stamping.
import http from 'node:http';
import { pino } from 'pino';

const received = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received.push({
      key: req.headers['x-api-key'],
      contentType: req.headers['content-type'],
      lines: body.split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    });
    res.writeHead(202);
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const logger = pino({
  level: 'info',
  name: 'native-name',
  transport: {
    target: new URL('../dist/index.js', import.meta.url).pathname,
    options: {
      url: `http://127.0.0.1:${port}`,
      apiKey: '***',
      serviceName: 'orders-api',
      environment: 'staging',
      batchSize: 3,
      flushIntervalMs: 200,
    },
  },
});

logger.info({ trace: { id: 'abc-123' } }, 'order created');
logger.error('payment failed');
logger.info('third line');
logger.info('fourth line');

const deadline = Date.now() + 5000;
let total = 0;
while (Date.now() < deadline) {
  total = received.reduce((n, r) => n + r.lines.length, 0);
  if (total >= 4) break;
  await new Promise((r) => setTimeout(r, 100));
}

const fail = (msg) => {
  console.error(`FAIL: ${msg}`);
  server.close();
  process.exit(1);
};

if (total < 4) fail(`expected >=4 shipped lines, got ${total}`);
if (!received.every((r) => r.key === '***')) fail('X-API-Key header missing on some batches');
if (!received.every((r) => String(r.contentType).includes('x-ndjson'))) fail('content-type not NDJSON');
const all = received.flatMap((r) => r.lines);
if (!all.every((l) => l.service?.name === 'orders-api')) fail('serviceName not stamped on all lines');
if (!all.every((l) => l.service?.environment === 'staging')) fail('environment not stamped');
const traced = all.find((l) => l.msg === 'order created');
if (traced?.trace?.id !== 'abc-123') fail('existing nested fields lost during stamping');
if (!all.some((l) => l.level === 50)) fail('error line missing/level lost');

console.log(`OK: ${total} lines received across ${received.length} NDJSON batches, headers + service stamping correct`);
server.close();
logger.destroy?.();
process.exit(0);
