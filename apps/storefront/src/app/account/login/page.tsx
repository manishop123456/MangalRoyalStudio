'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { API_BASE_URL, storefrontFetch } from '../../../lib/storefront-data';
import { useStorefront } from '../../../components/StorefrontShell';
import { friendlyApiError } from '../../../lib/customer-messages';
import { GoogleSignInButton, GOOGLE_SIGNIN_ERRORS } from '../../../components/GoogleSignInButton';
import { safeNextPath } from '../../../lib/safe-next-path';


export default function CustomerLoginPage() {
  const router = useRouter();
  const { setCustomer } = useStorefront();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [nextPath, setNextPath] = useState('/account');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setNextPath(safeNextPath(params.get('next')));
    const googleError = params.get('google');
    if (googleError) setErrorMessage(GOOGLE_SIGNIN_ERRORS[googleError] ?? GOOGLE_SIGNIN_ERRORS.failed!);
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    try {
      const res = await storefrontFetch(`${API_BASE_URL}/auth/customer/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.csrfToken === 'string' && data.csrfToken && data.customer) {
        setCustomer(data.customer, data.csrfToken);
        router.push(nextPath);
        return;
      }
      setErrorMessage(friendlyApiError(res.status, data, 'Invalid email or password.'));
      return;
    } catch {
      setErrorMessage('Unable to connect to authentication server. Please try again.');
    }
  };

  return (
    <div style={{ maxWidth: '460px', margin: '0 auto', padding: '64px 24px 80px' }}>
      <div style={{ textAlign: 'center', marginBottom: '28px' }}>
        <p className="mrs-section-eyebrow-script" style={{ fontSize: '44px' }}>
          Welcome back
        </p>
        <h1 className="mrs-section-heading-serif" style={{ fontSize: '32px' }}>
          SIGN IN
        </h1>
      </div>

      <form onSubmit={handleLogin} style={{ display: 'grid', gap: '16px' }}>
        {errorMessage ? (
          <div role="alert" style={{ padding: '10px 12px', background: '#FDF2F2', border: '1px solid #E5B4B4', color: 'var(--mrs-burgundy)', fontSize: '13px' }}>
            {errorMessage}
          </div>
        ) : null}
        <GoogleSignInButton returnTo={nextPath} />
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Email Address"
          style={{ padding: '12px 14px', border: '1px solid #D5CBC8' }}
        />
        <input
          type="password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="Password"
          style={{ padding: '12px 14px', border: '1px solid #D5CBC8' }}
        />
        <button
          type="submit"
          style={{
            padding: '14px',
            background: 'var(--mrs-burgundy)',
            color: '#FFFFFF',
            border: 0,
            fontSize: '12px',
            letterSpacing: '1.2px',
            textTransform: 'uppercase',
            cursor: 'pointer',
          }}
        >
          Sign In
        </button>
      </form>

      <div style={{ textAlign: 'center', marginTop: '16px', fontSize: '13px' }}>
        <Link href="/account/forgot-password" style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
          Forgot your password?
        </Link>
      </div>

      <div style={{ textAlign: 'center', marginTop: '20px', fontSize: '13px' }}>
        New to Mangal Royal Studio?{' '}
        <Link href={nextPath === '/account' ? '/account/register' : `/account/register?next=${encodeURIComponent(nextPath)}`} style={{ color: 'var(--mrs-burgundy)', textDecoration: 'underline' }}>
          Create an Account
        </Link>
      </div>
    </div>
  );
}

