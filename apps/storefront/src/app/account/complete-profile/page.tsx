'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { API_BASE_URL, storefrontFetch } from '../../../lib/storefront-data';
import { friendlyApiError } from '../../../lib/customer-messages';
import { useStorefront } from '../../../components/StorefrontShell';
import { safeNextPath } from '../../../lib/safe-next-path';

const inputStyle: React.CSSProperties = { padding: '12px 14px', border: '1px solid #D5CBC8' };

/** Shown after the first Google sign-in: Google does not share a mobile number, so we ask for one here. */
export default function CompleteProfilePage() {
  const { customer, setCustomer } = useStorefront();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [nextPath, setNextPath] = useState('/account');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setNextPath(safeNextPath(new URLSearchParams(window.location.search).get('next')));
  }, []);

  useEffect(() => {
    if (!customer) return;
    setFirstName((v) => v || customer.firstName || '');
    setLastName((v) => v || customer.lastName || '');
    setPhone((v) => v || customer.phone || '');
  }, [customer]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await storefrontFetch(`${API_BASE_URL}/account/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firstName, lastName, phone }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(friendlyApiError(res.status, data, 'We could not save your mobile number. Please check it and try again.'));
        return;
      }
      const me = await storefrontFetch(`${API_BASE_URL}/auth/customer/me`);
      const session = await me.json().catch(() => ({}));
      if (me.ok && session.customer && typeof session.csrfToken === 'string') {
        setCustomer(session.customer, session.csrfToken);
      }
      window.location.assign(nextPath);
    } catch {
      setError('Unable to reach the account service. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!customer) {
    return (
      <div style={{ maxWidth: '460px', margin: '0 auto', padding: '64px 24px 80px', textAlign: 'center' }}>
        <p style={{ color: '#6B5B5B' }}>Loading your account…</p>
        <Link href="/account/login" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '460px', margin: '0 auto', padding: '64px 24px 80px' }}>
      <div style={{ textAlign: 'center', marginBottom: '28px' }}>
        <p className="mrs-section-eyebrow-script" style={{ fontSize: '44px' }}>
          Almost done
        </p>
        <h1 className="mrs-section-heading-serif" style={{ fontSize: '30px' }}>
          ADD YOUR MOBILE NUMBER
        </h1>
        <p style={{ fontSize: '14px', color: '#6B5B5B', lineHeight: 1.6 }}>
          Signed in as {customer.email}. We use your mobile number for delivery updates and to help you if you are locked out.
        </p>
      </div>
      <form onSubmit={submit} style={{ display: 'grid', gap: '14px' }} data-testid="complete-profile">
        {error ? (
          <div role="alert" style={{ padding: '10px 12px', background: '#FDF2F2', border: '1px solid #E5B4B4', color: 'var(--mrs-burgundy)', fontSize: '13px' }}>
            {error}
          </div>
        ) : null}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '12px' }}>
          <input required value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="First Name" style={inputStyle} />
          <input required value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Last Name" style={inputStyle} />
        </div>
        <input
          type="tel"
          required
          inputMode="tel"
          autoComplete="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Mobile Number (10 digits)"
          style={inputStyle}
        />
        <button
          type="submit"
          disabled={busy}
          style={{ padding: '14px', background: 'var(--mrs-burgundy)', color: '#FFFFFF', border: 0, fontSize: '12px', letterSpacing: '1.2px', textTransform: 'uppercase', cursor: 'pointer', opacity: busy ? 0.7 : 1 }}
        >
          {busy ? 'Saving…' : 'Save and continue'}
        </button>
      </form>
    </div>
  );
}
