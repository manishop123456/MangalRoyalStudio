'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { API_BASE_URL } from '../../../lib/storefront-data';
import { friendlyApiError } from '../../../lib/customer-messages';

const inputStyle: React.CSSProperties = { padding: '12px 14px', border: '1px solid #D5CBC8' };

export default function ResetPasswordPage() {
  // undefined = not read yet, null = no token in the link.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    // The token travels in the URL fragment, so it never reaches server logs or Referer headers.
    const t = new URLSearchParams(window.location.hash.slice(1)).get('token');
    setToken(t);
    if (t) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${API_BASE_URL}/auth/password/reset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setDone(true);
        return;
      }
      setError(friendlyApiError(res.status, data, 'This reset link is invalid or has expired.'));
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
          Almost there
        </p>
        <h1 className="mrs-section-heading-serif" style={{ fontSize: '32px' }}>
          CHOOSE A NEW PASSWORD
        </h1>
      </div>
      {done ? (
        <div role="status" style={{ textAlign: 'center', fontSize: '14px', color: '#4A433E' }}>
          <p>Your password has been changed and you have been signed out everywhere.</p>
          <Link href="/account/login" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
            Sign in with your new password
          </Link>
        </div>
      ) : token === undefined ? null : token === null ? (
        <div role="alert" style={{ textAlign: 'center', fontSize: '14px' }}>
          <p>This reset link is invalid or has expired.</p>
          <Link href="/account/forgot-password" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
            Request a new link
          </Link>
        </div>
      ) : (
        <form onSubmit={submit} style={{ display: 'grid', gap: '16px' }}>
          {error ? (
            <div role="alert" style={{ padding: '10px 12px', background: '#FDF2F2', border: '1px solid #E5B4B4', color: 'var(--mrs-burgundy)', fontSize: '13px' }}>
              {error}{' '}
              <Link href="/account/forgot-password" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
                Request a new link
              </Link>
            </div>
          ) : null}
          <input
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="New password (min 8 characters)"
            style={inputStyle}
          />
          <input
            type="password"
            required
            minLength={8}
            maxLength={128}
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Repeat new password"
            style={inputStyle}
          />
          <button
            type="submit"
            disabled={busy}
            style={{
              padding: '14px',
              background: 'var(--mrs-burgundy)',
              color: '#FFFFFF',
              border: 0,
              fontSize: '12px',
              letterSpacing: '1.2px',
              textTransform: 'uppercase',
              cursor: 'pointer',
              opacity: busy ? 0.7 : 1,
            }}
          >
            {busy ? 'Saving…' : 'Save new password'}
          </button>
        </form>
      )}
    </div>
  );
}
