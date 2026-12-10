'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL, storefrontFetch } from '../../lib/storefront-data';
import { useStorefront } from '../../components/StorefrontShell';
import { CustomerFacingError, friendlyApiError, friendlyThrown } from '../../lib/customer-messages';

/**
 * My Account settings: profile, password, PAN (masked), saved addresses and the account deletion request.
 * All data comes from /api/account/*; nothing sensitive is kept in browser storage.
 */

interface Address {
  id: string;
  fullName: string;
  phone: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  pincode: string;
  isDefault: boolean;
}

interface AccountData {
  customer: {
    email: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    emailVerified: boolean;
    createdAt: string;
    pan: string | null;
  };
  addresses: Address[];
  deletionRequest: { status: string; requestedAt: string } | null;
  panStorageAvailable: boolean;
}

const card: React.CSSProperties = { background: '#FAF7F4', border: '1px solid #E6E0DE', padding: '22px', marginBottom: '20px' };
const h2: React.CSSProperties = { fontFamily: 'var(--font-serif)', fontSize: '22px', margin: '0 0 14px 0' };
const input: React.CSSProperties = { padding: '10px 12px', border: '1px solid #D5CBC8', fontSize: '14px', width: '100%', boxSizing: 'border-box' };
const primary: React.CSSProperties = {
  padding: '10px 18px',
  background: 'var(--mrs-burgundy)',
  color: '#FFFFFF',
  border: 0,
  fontSize: '11px',
  letterSpacing: '1px',
  textTransform: 'uppercase',
  cursor: 'pointer',
};
const link: React.CSSProperties = { background: 'none', border: 0, padding: 0, color: 'var(--mrs-burgundy)', textDecoration: 'underline', cursor: 'pointer', fontSize: '13px' };
const grid2: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: '10px' };

async function call<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await storefrontFetch(`${API_BASE_URL}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CustomerFacingError(friendlyApiError(res.status, data, fallback));
  return data as T;
}

function Message({ error, notice }: { error: string; notice: string }) {
  if (error) return <p role="alert" style={{ color: 'var(--mrs-error)', fontSize: '13px', margin: '8px 0 0' }}>{error}</p>;
  if (notice) return <p role="status" style={{ color: '#166534', fontSize: '13px', margin: '8px 0 0' }}>{notice}</p>;
  return null;
}

const emptyAddress = { fullName: '', phone: '', line1: '', line2: '', city: '', state: '', pincode: '', isDefault: false };

export default function AccountSettings() {
  const { customer, setCustomer } = useStorefront();
  const [data, setData] = useState<AccountData | null>(null);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(() => {
    call<AccountData>('/account/profile', { method: 'GET' }, 'Unable to load your account details.')
      .then(setData)
      .catch((e) => setLoadError(friendlyThrown(e, 'Unable to load your account details.')));
  }, []);
  useEffect(() => load(), [load]);

  // Profile
  const [profile, setProfile] = useState({ firstName: '', lastName: '', phone: '' });
  const [profileMsg, setProfileMsg] = useState({ error: '', notice: '' });
  useEffect(() => {
    if (data) setProfile({ firstName: data.customer.firstName, lastName: data.customer.lastName, phone: data.customer.phone ?? '' });
  }, [data]);
  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileMsg({ error: '', notice: '' });
    try {
      const next = await call<AccountData>('/account/profile', { method: 'PUT', body: JSON.stringify(profile) }, 'Unable to save your details.');
      setData(next);
      if (customer) setCustomer({ ...customer, firstName: next.customer.firstName, lastName: next.customer.lastName, phone: next.customer.phone ?? '' });
      setProfileMsg({ error: '', notice: 'Details saved.' });
    } catch (err) {
      setProfileMsg({ error: friendlyThrown(err, 'Unable to save your details.'), notice: '' });
    }
  };

  // Password
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [pwMsg, setPwMsg] = useState({ error: '', notice: '' });
  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg({ error: '', notice: '' });
    try {
      const res = await call<{ csrfToken: string }>('/account/password', { method: 'POST', body: JSON.stringify(pw) }, 'Unable to change your password.');
      if (customer) setCustomer(customer, res.csrfToken);
      setPw({ currentPassword: '', newPassword: '' });
      setPwMsg({ error: '', notice: 'Password changed. Other devices have been signed out.' });
    } catch (err) {
      setPwMsg({ error: friendlyThrown(err, 'Unable to change your password.'), notice: '' });
    }
  };

  // PAN
  const [pan, setPan] = useState('');
  const [panMsg, setPanMsg] = useState({ error: '', notice: '' });
  const savePan = async (e: React.FormEvent) => {
    e.preventDefault();
    setPanMsg({ error: '', notice: '' });
    try {
      await call('/account/pan', { method: 'PUT', body: JSON.stringify({ pan }) }, 'Unable to save your PAN.');
      setPan('');
      load();
      setPanMsg({ error: '', notice: 'PAN saved.' });
    } catch (err) {
      setPanMsg({ error: friendlyThrown(err, 'Unable to save your PAN.'), notice: '' });
    }
  };
  const removePan = async () => {
    if (!window.confirm('Remove the PAN saved on your account?')) return;
    try {
      await call('/account/pan', { method: 'DELETE' }, 'Unable to remove your PAN.');
      load();
      setPanMsg({ error: '', notice: 'PAN removed.' });
    } catch (err) {
      setPanMsg({ error: friendlyThrown(err, 'Unable to remove your PAN.'), notice: '' });
    }
  };

  // Addresses
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [addr, setAddr] = useState(emptyAddress);
  const [addrMsg, setAddrMsg] = useState({ error: '', notice: '' });
  const startEdit = (a?: Address) => {
    setAddrMsg({ error: '', notice: '' });
    setEditing(a ? a.id : 'new');
    setAddr(a ? { ...a, line2: a.line2 ?? '', phone: a.phone.replace(/^\+91/, '') } : emptyAddress);
  };
  const saveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddrMsg({ error: '', notice: '' });
    try {
      const path = editing === 'new' ? '/account/addresses' : `/account/addresses/${encodeURIComponent(editing || '')}`;
      const res = await call<{ addresses: Address[] }>(
        path,
        { method: editing === 'new' ? 'POST' : 'PUT', body: JSON.stringify(addr) },
        'Unable to save this address.'
      );
      setData((d) => (d ? { ...d, addresses: res.addresses } : d));
      setEditing(null);
      setAddrMsg({ error: '', notice: 'Address saved.' });
    } catch (err) {
      setAddrMsg({ error: friendlyThrown(err, 'Unable to save this address.'), notice: '' });
    }
  };
  const deleteAddress = async (a: Address) => {
    if (!window.confirm('Delete this address?')) return;
    try {
      const res = await call<{ addresses: Address[] }>(`/account/addresses/${encodeURIComponent(a.id)}`, { method: 'DELETE' }, 'Unable to delete this address.');
      setData((d) => (d ? { ...d, addresses: res.addresses } : d));
    } catch (err) {
      setAddrMsg({ error: friendlyThrown(err, 'Unable to delete this address.'), notice: '' });
    }
  };
  const makeDefault = async (a: Address) => {
    try {
      const res = await call<{ addresses: Address[] }>(
        `/account/addresses/${encodeURIComponent(a.id)}`,
        { method: 'PUT', body: JSON.stringify({ ...a, isDefault: true }) },
        'Unable to update this address.'
      );
      setData((d) => (d ? { ...d, addresses: res.addresses } : d));
    } catch (err) {
      setAddrMsg({ error: friendlyThrown(err, 'Unable to update this address.'), notice: '' });
    }
  };

  // Deletion request
  const [del, setDel] = useState({ password: '', reason: '' });
  const [delOpen, setDelOpen] = useState(false);
  const [delMsg, setDelMsg] = useState({ error: '', notice: '' });
  const requestDeletion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.confirm('Send a request to delete your account? The studio will confirm by email.')) return;
    setDelMsg({ error: '', notice: '' });
    try {
      await call('/account/deletion-request', { method: 'POST', body: JSON.stringify(del) }, 'Unable to send your request.');
      setDel({ password: '', reason: '' });
      setDelOpen(false);
      load();
      setDelMsg({ error: '', notice: 'Request received. The studio will process it and confirm by email.' });
    } catch (err) {
      setDelMsg({ error: friendlyThrown(err, 'Unable to send your request.'), notice: '' });
    }
  };

  if (loadError) return <p role="alert" style={{ color: 'var(--mrs-error)' }}>{loadError}</p>;
  if (!data) return <p>Loading your details…</p>;

  return (
    <div data-testid="account-settings">
      <section style={card} aria-labelledby="acct-profile">
        <h2 id="acct-profile" style={h2}>Your details</h2>
        <p style={{ fontSize: '13px', color: '#6B5B5B', margin: '0 0 12px' }}>
          {data.customer.email} {data.customer.emailVerified ? '• verified' : '• not verified'} • member since{' '}
          {new Date(data.customer.createdAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}
        </p>
        <form onSubmit={saveProfile} style={{ display: 'grid', gap: '10px' }}>
          <div style={grid2}>
            <input aria-label="First name" required maxLength={80} value={profile.firstName} onChange={(e) => setProfile({ ...profile, firstName: e.target.value })} style={input} />
            <input aria-label="Last name" required maxLength={80} value={profile.lastName} onChange={(e) => setProfile({ ...profile, lastName: e.target.value })} style={input} />
          </div>
          <input aria-label="Mobile number" required inputMode="tel" placeholder="Mobile number (10 digits)" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} style={input} />
          <div><button type="submit" style={primary}>Save details</button></div>
          <Message {...profileMsg} />
        </form>
      </section>

      <section style={card} aria-labelledby="acct-addresses">
        <h2 id="acct-addresses" style={h2}>Saved addresses</h2>
        {data.addresses.length === 0 && editing === null ? <p style={{ fontSize: '14px', color: '#6B5B5B' }}>No saved addresses yet.</p> : null}
        {data.addresses.map((a) =>
          editing === a.id ? null : (
            <div key={a.id} style={{ borderBottom: '1px solid #E6E0DE', padding: '10px 0', fontSize: '14px', lineHeight: 1.6 }}>
              <strong>{a.fullName}</strong> {a.isDefault ? <span style={{ fontSize: '11px', background: '#FBE8DB', padding: '1px 6px', marginLeft: 6 }}>Default</span> : null}
              <br />
              {a.line1}
              {a.line2 ? `, ${a.line2}` : ''}, {a.city}, {a.state} {a.pincode}
              <br />
              {a.phone}
              <div style={{ display: 'flex', gap: '14px', marginTop: '4px' }}>
                <button type="button" style={link} onClick={() => startEdit(a)}>Edit</button>
                {!a.isDefault ? <button type="button" style={link} onClick={() => makeDefault(a)}>Make default</button> : null}
                <button type="button" style={{ ...link, color: 'var(--mrs-error)' }} onClick={() => deleteAddress(a)}>Delete</button>
              </div>
            </div>
          )
        )}
        {editing ? (
          <form onSubmit={saveAddress} style={{ display: 'grid', gap: '10px', marginTop: '12px' }}>
            <div style={grid2}>
              <input aria-label="Full name" required placeholder="Full name" value={addr.fullName} onChange={(e) => setAddr({ ...addr, fullName: e.target.value })} style={input} />
              <input aria-label="Phone" required inputMode="tel" placeholder="Mobile (10 digits)" value={addr.phone} onChange={(e) => setAddr({ ...addr, phone: e.target.value })} style={input} />
            </div>
            <input aria-label="Address line 1" required placeholder="House / flat, street" value={addr.line1} onChange={(e) => setAddr({ ...addr, line1: e.target.value })} style={input} />
            <input aria-label="Address line 2" placeholder="Area, landmark (optional)" value={addr.line2} onChange={(e) => setAddr({ ...addr, line2: e.target.value })} style={input} />
            <div style={grid2}>
              <input aria-label="City" required placeholder="City" value={addr.city} onChange={(e) => setAddr({ ...addr, city: e.target.value })} style={input} />
              <input aria-label="State" required placeholder="State" value={addr.state} onChange={(e) => setAddr({ ...addr, state: e.target.value })} style={input} />
              <input aria-label="PIN code" required inputMode="numeric" pattern="[1-9][0-9]{5}" placeholder="PIN code" value={addr.pincode} onChange={(e) => setAddr({ ...addr, pincode: e.target.value })} style={input} />
            </div>
            <label style={{ fontSize: '13px' }}>
              <input type="checkbox" checked={addr.isDefault} onChange={(e) => setAddr({ ...addr, isDefault: e.target.checked })} /> Use as my default address
            </label>
            <div style={{ display: 'flex', gap: '12px' }}>
              <button type="submit" style={primary}>Save address</button>
              <button type="button" style={link} onClick={() => setEditing(null)}>Cancel</button>
            </div>
          </form>
        ) : (
          <button type="button" style={{ ...link, marginTop: '10px' }} onClick={() => startEdit()}>+ Add an address</button>
        )}
        <Message {...addrMsg} />
      </section>

      <section style={card} aria-labelledby="acct-pan">
        <h2 id="acct-pan" style={h2}>PAN (optional)</h2>
        <p style={{ fontSize: '13px', color: '#6B5B5B', margin: '0 0 10px' }}>
          Indian law requires a PAN for purchases of ₹2,00,000 or more. It is stored encrypted and only the last four characters are ever shown.
        </p>
        {data.customer.pan ? (
          <p style={{ fontSize: '14px', margin: '0 0 10px' }}>
            On file: <strong data-testid="pan-masked">{data.customer.pan}</strong>{' '}
            <button type="button" style={{ ...link, marginLeft: 10 }} onClick={removePan}>Remove</button>
          </p>
        ) : null}
        {data.panStorageAvailable ? (
          <form onSubmit={savePan} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <input
              aria-label="PAN"
              required
              maxLength={10}
              autoComplete="off"
              placeholder={data.customer.pan ? 'Replace PAN' : 'ABCDE1234F'}
              value={pan}
              onChange={(e) => setPan(e.target.value.toUpperCase())}
              style={{ ...input, maxWidth: '220px', textTransform: 'uppercase' }}
            />
            <button type="submit" style={primary}>{data.customer.pan ? 'Replace' : 'Save PAN'}</button>
          </form>
        ) : (
          <p style={{ fontSize: '13px', color: '#6B5B5B' }}>Adding a PAN is not available yet.</p>
        )}
        <Message {...panMsg} />
      </section>

      <section style={card} aria-labelledby="acct-password">
        <h2 id="acct-password" style={h2}>Change password</h2>
        <form onSubmit={changePassword} style={{ display: 'grid', gap: '10px', maxWidth: '420px' }}>
          <input aria-label="Current password" type="password" required autoComplete="current-password" placeholder="Current password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} style={input} />
          <input aria-label="New password" type="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="New password (min 8 characters)" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} style={input} />
          <div><button type="submit" style={primary}>Change password</button></div>
          <Message {...pwMsg} />
        </form>
      </section>

      <section style={{ ...card, background: '#FFFFFF' }} aria-labelledby="acct-delete">
        <h2 id="acct-delete" style={h2}>Delete my account</h2>
        {data.deletionRequest ? (
          <p role="status" style={{ fontSize: '14px' }}>
            Deletion requested on {new Date(data.deletionRequest.requestedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}. The studio will confirm by email.
          </p>
        ) : delOpen ? (
          <form onSubmit={requestDeletion} style={{ display: 'grid', gap: '10px', maxWidth: '480px' }}>
            <p style={{ fontSize: '13px', color: '#6B5B5B', margin: 0 }}>
              We will remove your personal details and close your account. Invoices for past orders are kept as the law requires.
            </p>
            <textarea aria-label="Reason (optional)" maxLength={500} placeholder="Reason (optional)" value={del.reason} onChange={(e) => setDel({ ...del, reason: e.target.value })} style={{ ...input, minHeight: '70px' }} />
            <input aria-label="Confirm with your password" type="password" required autoComplete="current-password" placeholder="Your password" value={del.password} onChange={(e) => setDel({ ...del, password: e.target.value })} style={input} />
            <div style={{ display: 'flex', gap: '12px' }}>
              <button type="submit" style={{ ...primary, background: 'var(--mrs-error)' }}>Request deletion</button>
              <button type="button" style={link} onClick={() => setDelOpen(false)}>Cancel</button>
            </div>
          </form>
        ) : (
          <button type="button" style={{ ...link, color: 'var(--mrs-error)' }} onClick={() => setDelOpen(true)}>
            Request account deletion
          </button>
        )}
        <Message {...delMsg} />
      </section>
    </div>
  );
}
