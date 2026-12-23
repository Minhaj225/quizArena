import type { Config } from '../config.js';
import type { Logger } from '../logger.js';

export type Mail = {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments: { filename: string; content: Buffer }[];
  /** Resend sends one email per key within 24 hours, so a repeated request does no harm. */
  idempotencyKey: string;
};

export type Mailer = {
  /** False when there is no API key: emails are then only logged. */
  enabled: boolean;
  send: (mail: Mail) => Promise<void>;
};

/** Trying again cannot help. */
export class PermanentMailError extends Error {}

const TIMEOUT_MS = 10_000;
/** Conflicts with a request that is still running. */
const BUSY = ['concurrent_idempotent_requests', 'resource_locked'];
/** The key was used with other contents, so the host has this report already. */
const SENT_BEFORE = 'invalid_idempotent_request';

/** Sends through Resend's HTTP API. */
export function createMailer(
  config: Pick<Config, 'resendApiKey' | 'emailFrom'>,
  logger: Logger,
  { baseUrl = 'https://api.resend.com' } = {},
): Mailer {
  const { resendApiKey, emailFrom } = config;
  if (!resendApiKey) {
    return {
      enabled: false,
      send({ idempotencyKey: key, text }) {
        logger.info({ key }, 'email not sent: RESEND_API_KEY is empty');
        logger.debug({ key, text }, 'email text');
        return Promise.resolve();
      },
    };
  }

  return {
    enabled: true,
    async send({ to, attachments, idempotencyKey, ...content }) {
      const res = await fetch(`${baseUrl}/emails`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          from: emailFrom,
          to: [to],
          ...content,
          attachments: attachments.map((file) => ({
            filename: file.filename,
            content: file.content.toString('base64'),
          })),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.ok) return;
      const { name = '', message = '' } = (await res.json().catch(() => ({}))) as {
        name?: string;
        message?: string;
      };
      if (res.status === 409 && name === SENT_BEFORE) return;
      // Resend quotes email addresses in some messages, and this one gets logged.
      const reason = `Resend: ${res.status} ${name} ${message.replace(/[^\s(<`]+@[^\s)>`]+/g, '…')}`;
      const temporary =
        res.status >= 500 || res.status === 429 || (res.status === 409 && BUSY.includes(name));
      throw temporary ? new Error(reason) : new PermanentMailError(reason);
    },
  };
}
