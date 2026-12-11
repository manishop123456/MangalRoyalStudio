'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { API_BASE_URL } from '../../../lib/storefront-data';
import { friendlyApiError } from '../../../lib/customer-messages';
import { whatsappHref } from '../../../lib/site-links';

const inputStyle: React.CSSProperties = { padding: '12px 14px', border: '1px solid #D5CBC8' };
const buttonStyle: React.CSSProperties = {
  padding: '14px',
  background: 'var(--mrs-burgundy)',
  color: '#FFFFFF',
  border: 0,
  fontSize: '12px',
  letterSpacing: '1.2px',
  textTransform: 'uppercase',
  cursor: 'pointer',
};

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  /** Set when the studio resets passwords over WhatsApp (no email provider configured). */
  const [whatsappMessage, setWhatsappMessage] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`${API_BASE_URL}/auth/password/forgot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 202) {
        setSent(true);
        return;
      }
      if (res.ok && data.channel === 'WHATSAPP' && typeof data.message === 'string') {
        setWhatsappMessage(data.message);
        return;
      }
      setError(friendlyApiError(res.status, data, 'We could not send a reset link. Please try again.'));
    } catch {
      setError('Unable to reach the account service. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: '460px', margin: '0 auto', padding: '64px 24px 80px' }}>
      <div style={{ textAlign: 'center', marginBottom: '28px' }}>
        <p className="mrs-section-eyebrow-script" style={{ fontSize: '44px' }}>
          Forgotten it?
        </p>
        <h1 className="mrs-section-heading-serif" style={{ fontSize: '32px' }}>
          RESET PASSWORD
        </h1>
      </div>
      {whatsappMessage ? (
        <div role="status" data-testid="forgot-whatsapp" style={{ textAlign: 'center', fontSize: '14px', color: '#4A433E', lineHeight: 1.6 }}>
          <p>{whatsappMessage}</p>
          <p>The link works once and expires in 30 minutes.</p>
          <a
            href={whatsappHref(`Hi, please send me a password reset link for my Mangal Royal Studio account (${email.trim().toLowerCase()}).`)}
            target="_blank"
            rel="noopener noreferrer"
            style={{ ...buttonStyle, display: 'inline-block', margin: '8px 0 16px', textDecoration: 'none' }}
          >
            WhatsApp 98678 98400
          </a>
          <div>
            <Link href="/account/login" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
              Back to sign in
            </Link>
          </div>
        </div>
      ) : sent ? (
        <div role="status" style={{ textAlign: 'center', fontSize: '14px', color: '#4A433E', lineHeight: 1.6 }}>
          <p>If an account exists for {email.trim().toLowerCase()}, we have emailed a link to choose a new password.</p>
          <p>The link works once and expires in 30 minutes. Check your spam folder if it does not arrive.</p>
          <Link href="/account/login" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} style={{ display: 'grid', gap: '16px' }}>
          <p style={{ fontSize: '14px', color: '#6B5B5B', margin: 0 }}>
            Enter the email address you signed up with and we will send you a reset link.
          </p>
          {error ? (
            <div role="alert" style={{ padding: '10px 12px', background: '#FDF2F2', border: '1px solid #E5B4B4', color: 'var(--mrs-burgundy)', fontSize: '13px' }}>
              {error}
            </div>
          ) : null}
          <input
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email Address"
            style={inputStyle}
          />
          <button type="submit" disabled={busy} style={{ ...buttonStyle, opacity: busy ? 0.7 : 1 }}>
            {busy ? 'Sending…' : 'Send reset link'}
          </button>
          <div style={{ textAlign: 'center', fontSize: '13px' }}>
            <Link href="/account/login" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
              Back to sign in
            </Link>
          </div>
        </form>
      )}
    </div>
  );
}
