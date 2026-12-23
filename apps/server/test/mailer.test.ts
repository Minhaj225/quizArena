import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { pino } from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { createMailer, PermanentMailError, type Mail } from '../src/infra/mailer.js';

const silent = pino({ level: 'silent' });
const mail: Mail = {
  to: 'ana@example.com',
  subject: 'Results: Capitals',
  html: '<p>Hi</p>',
  text: 'Hi',
  attachments: [{ filename: 'results.csv', content: Buffer.from('Rank,Nickname\r\n') }],
  idempotencyKey: 'report-abc',
};

const servers: http.Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

/** Stands in for Resend, and remembers what it was sent. */
async function resend(status: number, body: object) {
  const requests: {
    method?: string;
    url?: string;
    headers: http.IncomingHttpHeaders;
    body: unknown;
  }[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk.toString()));
    req.on('end', () => {
      const { method = '', url = '', headers } = req;
      requests.push({ method, url, headers, body: JSON.parse(raw) as unknown });
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    });
  });
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const config = { resendApiKey: 're_secret', emailFrom: 'QuizArena <r@example.com>' };
  return { requests, mailer: createMailer(config, silent, { baseUrl }) };
}

describe('with an API key', () => {
  it("sends Resend's request", async () => {
    const { requests, mailer } = await resend(200, { id: '1' });
    expect(mailer.enabled).toBe(true);
    await mailer.send(mail);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      url: '/emails',
      headers: {
        authorization: 'Bearer re_secret',
        'idempotency-key': 'report-abc',
        'content-type': 'application/json',
      },
      body: {
        from: 'QuizArena <r@example.com>',
        to: ['ana@example.com'],
        subject: 'Results: Capitals',
        html: '<p>Hi</p>',
        text: 'Hi',
        attachments: [
          { filename: 'results.csv', content: Buffer.from('Rank,Nickname\r\n').toString('base64') },
        ],
      },
    });
  });

  it.each([
    [500, 'application_error'],
    [429, 'rate_limit_exceeded'],
    [409, 'concurrent_idempotent_requests'],
    [409, 'resource_locked'],
  ])('can be tried again after %i %s', async (status, name) => {
    const { mailer } = await resend(status, { name, message: 'later' });
    const error = await mailer.send(mail).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentMailError);
  });

  it.each([
    [401, 'restricted_api_key'],
    [403, 'validation_error'],
    [422, 'invalid_parameter'],
  ])('gives up after %i %s', async (status, name) => {
    const { mailer } = await resend(status, { name, message: 'no' });
    await expect(mailer.send(mail)).rejects.toBeInstanceOf(PermanentMailError);
  });

  it('counts a report that was sent before as sent', async () => {
    const { mailer } = await resend(409, { name: 'invalid_idempotent_request', message: 'used' });
    await expect(mailer.send(mail)).resolves.toBeUndefined();
  });

  it('keeps addresses out of the error, which ends up in the logs', async () => {
    const { mailer } = await resend(403, {
      name: 'validation_error',
      message: 'You can only send testing emails to your own email address (me@example.com).',
    });
    const error = (await mailer.send(mail).catch((err: unknown) => err)) as Error;
    expect(error.message).toContain('only send testing emails');
    expect(error.message).not.toContain('me@example.com');
  });

  it('can be tried again when Resend is unreachable', async () => {
    const { mailer } = await resend(200, {});
    servers.splice(0).forEach((server) => server.close());
    const error = await mailer.send(mail).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentMailError);
  });
});

describe('without an API key', () => {
  it('only logs, and not to whom', async () => {
    const lines: string[] = [];
    const logger = pino({ level: 'info' }, { write: (line: string) => void lines.push(line) });
    const mailer = createMailer({ resendApiKey: undefined, emailFrom: undefined }, logger);
    expect(mailer.enabled).toBe(false);
    await mailer.send(mail);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('report-abc');
    expect(lines[0]).not.toContain('ana@example.com');
  });
});
