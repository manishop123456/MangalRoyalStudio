import nodemailer, { type Transporter } from 'nodemailer';

/**
 * Outgoing email for customer accounts and orders.
 *
 * Transport, in order of preference:
 *  1. SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS; SMTP_SECURE defaults to true on port 465),
 *     e.g. Google Workspace: smtp.gmail.com:465 with a mailbox app password.
 *  2. Resend HTTP API (RESEND_API_KEY), kept for existing deployments and tests.
 * MAIL_FROM (legacy EMAIL_FROM) is the visible sender for both. Secrets are read from the environment only and are never logged.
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
  const from = env.MAIL_FROM?.trim() || env.EMAIL_FROM?.trim() || '';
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
    port > 0 && port <= 65535 &&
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
  const enabled = testTransport !== null || mailTransportKind(env) !== 'none';
  if (!enabled && !disabledLogged) {
    console.info('email disabled');
    disabledLogged = true;
  }
  return enabled;
}

/** Address that receives the store's copy of order emails (ORDER_NOTIFY_TO or STORE_NOTIFY_EMAIL), or null. */
export function storeNotifyAddress(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.ORDER_NOTIFY_TO?.trim() || env.STORE_NOTIFY_EMAIL?.trim() || '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

let smtpTransport: Transporter | null = null;
let smtpTransportKey = '';

function getSmtpTransport(env: NodeJS.ProcessEnv): Transporter {
  const port = Number(env.SMTP_PORT);
  const secure = port === 465 || env.SMTP_SECURE?.trim().toLowerCase() === "true";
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

let disabledLogged = false;
export async function sendEmail(message: OutgoingEmail, env = process.env): Promise<void> {
  if (!isEmailConfigured(env)) return;
  for (let attempt = 0; ; attempt++) {
    try {
      return await deliver(message, env);
    } catch {
      console.warn('Email delivery failed', { attempt: attempt + 1 });
      if (attempt >= 2) throw new Error('Email delivery failed');
      await new Promise(resolve => setTimeout(resolve, 500 * 4 ** attempt));
    }
  }
}

async function deliver(message: OutgoingEmail, env: NodeJS.ProcessEnv = process.env): Promise<void> {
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
export function renderEmail(params: { heading: string; paragraphs: string[]; highlights?: number[]; images?: Record<number,string>; action?: { label: string; url: string }; footer?: string }): {
  html: string;
  text: string;
} {
  const body = params.paragraphs.map((p,i) => `${params.images?.[i] ? `<img src="${escapeHtml(params.images[i])}" width="96" alt="" style="display:block;margin-bottom:8px">` : ""}<p style="margin:0 0 14px;white-space:pre-line;${params.highlights?.includes(i) ? "background:#faf5eb;border-left:3px solid #bf995e;padding:14px;color:#7a1530;font-weight:bold" : ""}">${escapeHtml(p)}</p>`).join('');
  const action = params.action
    ? `<p style="margin:22px 0"><a href="${escapeHtml(params.action.url)}" style="background:#7a1f2b;color:#fff;padding:12px 20px;text-decoration:none;border-radius:4px;display:inline-block">${escapeHtml(params.action.label)}</a></p>`
    : '';
  const footer = escapeHtml(params.footer || 'Mangal Royal Studio');
  const site = 'https://mangalroyalstudio.com';
  const studio = 'Shop No. 2, Shyam Kamal, Tejpal Road, Agarwal Market, Vile Parle East, Mumbai 400057';
  const support = 'Phone / WhatsApp 9867898400 · Mon–Sun 10:30 am–9 pm · support@mangalroyalstudio.com';
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#faf5eb;color:#38272a;font:16px/1.55 Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
<!--[if mso]><table width="600"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:white;table-layout:fixed">
<tr><td align="center" style="padding:20px;background:#7a1530;color:#fff2cf;border-bottom:3px solid #bf995e;font:22px Georgia,serif">
<img width="84" src="${site}/apple-touch-icon.png" alt="" style="display:block;margin-bottom:8px">Mangal Royal Studio</td></tr>
<tr><td style="padding:24px;overflow-wrap:anywhere;word-wrap:break-word"><h1 style="margin:0 0 18px;font:24px Georgia,serif;color:#7a1530">${escapeHtml(params.heading)}</h1>${body}${action}</td></tr>
<tr><td style="background:#faf5eb;padding:22px;font-size:13px;border-top:1px solid #bf995e">${footer}<br>${studio}<br>${support}<br>
<a style="color:#7a1530" href="${site}/pages/return-policy">Return policy</a> · <a style="color:#7a1530" href="${site}/contact">Contact</a></td></tr></table>
<!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  const text = [params.heading, '', ...params.paragraphs, ...(params.action ? ['', `${params.action.label}: ${params.action.url}`] : []), '', params.footer || 'Mangal Royal Studio', studio, support, site + '/pages/return-policy', site + '/contact'].join('\n');
  return { html, text };
}

export function resetEmail(url: string) {
  return renderEmail({
    heading: 'Reset your password',
    paragraphs: [
      'We received a request to reset the password for your Mangal Royal Studio account.',
      'This link works once and expires in 30 minutes. If you did not ask for it, ignore this email; your password stays the same.',
    ],
    action: { label: 'Choose a new password', url },
  });
}

export function verificationEmail(url: string) {
  return renderEmail({
    heading: 'Verify your email address',
    paragraphs: [
      'Verify your email to activate your Mangal Royal Studio account.',
      'This link expires in 30 minutes. If you did not create an account, you can ignore this message.',
    ],
    action: { label: 'Verify email address', url },
  });
}
