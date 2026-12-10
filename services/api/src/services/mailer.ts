import nodemailer, { type Transporter } from 'nodemailer';

/**
 * Outgoing email for customer accounts and orders.
 *
 * Transport, in order of preference:
 *  1. SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS; SMTP_SECURE defaults to true on port 465),
 *     e.g. Google Workspace: smtp.gmail.com:465 with a mailbox app password.
 *  2. Resend HTTP API (RESEND_API_KEY), kept for existing deployments and tests.
 * EMAIL_FROM is the visible sender for both. Secrets are read from the environment only and are never logged.
 */

export interface OutgoingEmail {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
}

export type MailTransportKind = 'smtp' | 'resend' | 'none';

type TestTransport = (message: OutgoingEmail & { from: string }) => Promise<void>;
let testTransport: TestTransport | null = null;

/** Test hook: capture outgoing mail instead of sending it. Pass null to restore the real transport. */
export function setMailTransportForTests(transport: TestTransport | null): void {
  testTransport = transport;
}

const PLACEHOLDER = /^(replace_me|changeme|example)/i;
const configured = (value: string | undefined): value is string =>
  Boolean(value && value.trim() && !PLACEHOLDER.test(value.trim()));

export function emailFromAddress(env: NodeJS.ProcessEnv = process.env): string | null {
  const from = env.EMAIL_FROM?.trim() || '';
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) return null;
  if (address.toLowerCase().endsWith('@example.com')) return null;
  return from;
}

export function smtpConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const port = Number(env.SMTP_PORT || 0);
  return (
    configured(env.SMTP_HOST) &&
    Number.isInteger(port) &&
    port > 0 &&
    configured(env.SMTP_USER) &&
    configured(env.SMTP_PASS)
  );
}

export function mailTransportKind(env: NodeJS.ProcessEnv = process.env): MailTransportKind {
  if (!emailFromAddress(env)) return 'none';
  if (smtpConfigured(env)) return 'smtp';
  if (configured(env.RESEND_API_KEY)) return 'resend';
  return 'none';
}

export function isEmailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return testTransport !== null || mailTransportKind(env) !== 'none';
}

/** Address that receives the store's copy of order emails (STORE_NOTIFY_EMAIL), or null. */
export function storeNotifyAddress(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.STORE_NOTIFY_EMAIL?.trim() || '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

let smtpTransport: Transporter | null = null;
let smtpTransportKey = '';

function getSmtpTransport(env: NodeJS.ProcessEnv): Transporter {
  const port = Number(env.SMTP_PORT);
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE.trim().toLowerCase() === 'true' : port === 465;
  const key = `${env.SMTP_HOST}|${port}|${secure}|${env.SMTP_USER}`;
  if (!smtpTransport || smtpTransportKey !== key) {
    smtpTransport = nodemailer.createTransport({
      host: env.SMTP_HOST!.trim(),
      port,
      secure,
      requireTLS: !secure,
      auth: { user: env.SMTP_USER!.trim(), pass: env.SMTP_PASS! },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    smtpTransportKey = key;
  }
  return smtpTransport;
}

export async function sendEmail(message: OutgoingEmail, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const from = emailFromAddress(env);
  if (testTransport) {
    await testTransport({ ...message, from: from || 'test@localhost' });
    return;
  }
  const kind = mailTransportKind(env);
  if (kind === 'none' || !from) throw new Error('Email sending is not configured.');

  if (kind === 'smtp') {
    try {
      await getSmtpTransport(env).sendMail({
        from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        replyTo: message.replyTo,
      });
    } catch (err) {
      // SMTP errors can echo the server banner; keep only the code so no credentials or addresses leak.
      const code = (err as { code?: string; responseCode?: number })?.responseCode ?? (err as { code?: string })?.code;
      throw new Error(`SMTP delivery failed${code ? ` (${code})` : ''}.`);
    }
    return;
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY!.trim()}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({
      from,
      to: Array.isArray(message.to) ? message.to : [message.to],
      subject: message.subject,
      html: message.html,
      text: message.text,
      ...(message.replyTo ? { reply_to: message.replyTo } : {}),
    }),
  });
  if (!response.ok) throw new Error(`Email provider rejected the message (${response.status}).`);
}

/** Minimal HTML escaping for values interpolated into email bodies. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Branded, plain email layout shared by all customer emails. */
export function renderEmail(params: { heading: string; paragraphs: string[]; action?: { label: string; url: string }; footer?: string }): {
  html: string;
  text: string;
} {
  const body = params.paragraphs.map((p) => `<p style="margin:0 0 14px">${escapeHtml(p)}</p>`).join('');
  const action = params.action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(params.action.url)}" style="background:#7a1f2b;color:#fff;padding:12px 20px;text-decoration:none;border-radius:4px;display:inline-block">${escapeHtml(params.action.label)}</a></p>`
    : '';
  const footer = escapeHtml(params.footer || 'Mangal Royal Studio');
  const html = `<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#2b2222;line-height:1.5;max-width:560px;margin:0 auto;padding:24px"><h1 style="font-size:20px;color:#7a1f2b;margin:0 0 18px">${escapeHtml(params.heading)}</h1>${body}${action}<p style="margin-top:28px;font-size:12px;color:#7d6f6f">${footer}</p></body></html>`;
  const text = [params.heading, '', ...params.paragraphs, ...(params.action ? ['', `${params.action.label}: ${params.action.url}`] : []), '', params.footer || 'Mangal Royal Studio'].join('\n');
  return { html, text };
}
