'use client';

import React, { useEffect, useState } from 'react';
import { API_BASE_URL } from '../lib/storefront-data';
import { setCustomerSessionHint } from '../lib/customer-messages';

/**
 * "Continue with Google" (scopes: openid, email, profile; requested server-side).
 *
 * The button is a plain link to the API's /auth/google/start, which sets a short-lived signed flow cookie and sends
 * the browser to Google. Google returns to /api/v1/auth/google/callback, which issues the normal HttpOnly customer
 * session cookie and redirects back to `returnTo` (or to /account/complete-profile when no mobile number is on file).
 * The button only renders when the API reports Google sign-in as configured.
 */
export function GoogleSignInButton({ returnTo = '/account', label = 'Continue with Google' }: { returnTo?: string; label?: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    fetch(`${API_BASE_URL}/auth/google/status`)
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((data) => {
        if (active) setEnabled(data?.enabled === true);
      })
      .catch((error: unknown) => {
        console.warn('Google sign-in status unavailable', error);
        if (active) setEnabled(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (!enabled) return null;

  const href = `${API_BASE_URL}/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`;
  return (
    <div style={{ display: 'grid', gap: '14px' }}>
      <a
        href={href}
        data-testid="google-signin"
        // The session arrives as an HttpOnly cookie on the redirect back; the hint tells the shell to load it.
        onClick={() => setCustomerSessionHint(true)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '10px',
          padding: '12px 14px',
          border: '1px solid #D5CBC8',
          background: '#FFFFFF',
          color: '#3C3C3C',
          fontSize: '14px',
          fontWeight: 500,
          textDecoration: 'none',
        }}
      >
        <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
        </svg>
        {label}
      </a>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#8A7A7A', fontSize: '12px' }}>
        <span style={{ flex: 1, height: 1, background: '#E6E0DE' }} />
        or
        <span style={{ flex: 1, height: 1, background: '#E6E0DE' }} />
      </div>
    </div>
  );
}

/** Messages for the `?google=` reason the API callback adds when Google sign-in could not finish. */
export const GOOGLE_SIGNIN_ERRORS: Record<string, string> = {
  unavailable: 'Google sign-in is not available right now. Please sign in with your email and password.',
  cancelled: 'Google sign-in was cancelled.',
  expired: 'The Google sign-in took too long. Please try again.',
  failed: 'Google sign-in could not be completed. Please try again.',
  unverified: 'Your Google account email is not verified with Google, so it cannot be used to sign in.',
  inactive: 'This account is not active. Please WhatsApp us on 98678 98400.',
  linked_elsewhere: 'This email is already linked to a different Google account. Please sign in with that Google account or your password.',
};
