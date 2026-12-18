'use client';

import React, { useEffect, useState } from 'react';
import { API_BASE_URL, storefrontFetch } from '../../lib/storefront-data';

interface TimelineEvent {
  description: string;
  location: string | null;
  at: string | null;
  label: string | null;
}

interface ShipmentView {
  id: string;
  direction: 'OUTBOUND' | 'RETURN';
  docketNumber: string | null;
  status: string;
  statusLabel: string;
  estimatedDelivery: string | null;
  cancelled: boolean;
  events: TimelineEvent[];
}

interface ReturnRequestView {
  id: string;
  kind: 'RETURN' | 'EXCHANGE';
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'PICKUP_BOOKED' | 'CLOSED';
  reason: string;
  decisionNote: string | null;
  createdAt: string;
}

interface ReturnsView {
  eligible: boolean;
  reason: string | null;
  deadline: string | null;
  requests: ReturnRequestView[];
}

const fmtDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '';
const fmtDay = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : '';

const RETURN_STATUS_TEXT: Record<ReturnRequestView['status'], string> = {
  REQUESTED: 'Received — we will review it shortly',
  APPROVED: 'Approved — pickup will be arranged',
  REJECTED: 'Not approved',
  PICKUP_BOOKED: 'Pickup booked',
  CLOSED: 'Closed',
};

/** Courier timeline for one order: event descriptions, locations and times, newest last. */
export function ShipmentTimeline({ orderId }: { orderId: string }) {
  const [shipments, setShipments] = useState<ShipmentView[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    storefrontFetch(`${API_BASE_URL}/customer/orders/${encodeURIComponent(orderId)}/shipments`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (!cancelled) setShipments(Array.isArray(body?.shipments) ? body.shipments : []);
      })
      .catch(() => {
        if (!cancelled) setShipments([]);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  if (!shipments || shipments.length === 0) return null;
  return (
    <div style={{ marginTop: '14px', display: 'grid', gap: '14px' }}>
      {shipments.map((s) => (
        <section key={s.id} aria-label="Shipment tracking" data-testid="shipment-timeline" style={{ borderLeft: '3px solid var(--mrs-burgundy)', paddingLeft: '14px' }}>
          <div style={{ fontSize: '13px', fontWeight: 700, color: 'var(--mrs-burgundy)' }}>
            {s.direction === 'RETURN' ? 'Return pickup' : 'Shipment'}: {s.statusLabel}
          </div>
          <div style={{ fontSize: '12px', color: '#6B5B5B', marginTop: '2px' }}>
            Courier docket {s.docketNumber}
            {!s.cancelled && s.status !== 'SDELVD' && s.estimatedDelivery ? ` · Expected by ${fmtDay(s.estimatedDelivery)}` : ''}
          </div>
          <ol style={{ listStyle: 'none', margin: '10px 0 0', padding: 0, display: 'grid', gap: '8px' }}>
            {s.events.map((e, i) => {
              const last = i === s.events.length - 1;
              return (
                <li key={`${e.at}-${i}`} style={{ display: 'grid', gridTemplateColumns: '12px 1fr', gap: '10px', alignItems: 'start' }}>
                  <span
                    aria-hidden
                    style={{ width: '10px', height: '10px', borderRadius: '50%', marginTop: '5px', background: last ? 'var(--mrs-burgundy)' : '#C9BDB9' }}
                  />
                  <span style={{ fontSize: '13px' }}>
                    <strong style={{ fontWeight: last ? 700 : 500 }}>{e.description}</strong>
                    <span style={{ display: 'block', fontSize: '12px', color: '#6B5B5B' }}>
                      {[e.location, fmtDateTime(e.at)].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** 7-day return / exchange request for a delivered order. */
export function ReturnPanel({ orderId }: { orderId: string }) {
  const [view, setView] = useState<ReturnsView | null>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'RETURN' | 'EXCHANGE'>('RETURN');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = () =>
    storefrontFetch(`${API_BASE_URL}/customer/orders/${encodeURIComponent(orderId)}/returns`)
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => setView(body))
      .catch(() => setView(null));

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  if (!view) return null;
  const hasOpen = view.requests.some((r) => ['REQUESTED', 'APPROVED', 'PICKUP_BOOKED'].includes(r.status));
  if (!view.requests.length && !view.eligible) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await storefrontFetch(`${API_BASE_URL}/customer/orders/${encodeURIComponent(orderId)}/returns`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, reason }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(typeof body?.message === 'string' ? body.message : 'Could not send your request. Please try again.');
      } else {
        setOpen(false);
        setReason('');
        await load();
      }
    } catch {
      setError('Could not reach the store. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ marginTop: '14px', fontSize: '13px' }} data-testid="return-panel">
      {view.requests.map((r) => (
        <div key={r.id} style={{ marginBottom: '6px' }}>
          <strong>{r.kind === 'EXCHANGE' ? 'Exchange' : 'Return'} request:</strong> {RETURN_STATUS_TEXT[r.status]}
          {r.decisionNote ? ` (${r.decisionNote})` : ''}
        </div>
      ))}
      {view.eligible && !hasOpen && !open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{ padding: '8px 16px', border: '1px solid #190303', background: '#fff', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}
        >
          Request return / exchange
        </button>
      ) : null}
      {view.eligible && !hasOpen && view.deadline ? (
        <span style={{ marginLeft: '10px', color: '#6B5B5B' }}>You can request until {fmtDay(view.deadline)} (7 days from delivery).</span>
      ) : null}
      {open ? (
        <form onSubmit={submit} style={{ display: 'grid', gap: '8px', marginTop: '8px', maxWidth: '420px' }}>
          <select value={kind} onChange={(e) => setKind(e.target.value as 'RETURN' | 'EXCHANGE')} style={{ padding: '10px', border: '1px solid #D5CBC8' }}>
            <option value="RETURN">Return</option>
            <option value="EXCHANGE">Exchange</option>
          </select>
          <textarea
            required
            minLength={5}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Tell us why (at least a few words)"
            rows={3}
            style={{ padding: '10px', border: '1px solid #D5CBC8' }}
          />
          {error ? <div role="alert" style={{ color: '#8a1c1c' }}>{error}</div> : null}
          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="submit" disabled={busy} style={{ padding: '8px 16px', background: 'var(--mrs-burgundy)', color: '#fff', border: 0, fontSize: '12px', cursor: 'pointer' }}>
              {busy ? 'Sending…' : 'Send request'}
            </button>
            <button type="button" onClick={() => setOpen(false)} style={{ padding: '8px 16px', border: '1px solid #D5CBC8', background: '#fff', fontSize: '12px', cursor: 'pointer' }}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
