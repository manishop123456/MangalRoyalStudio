'use client';

import React, { useCallback, useEffect, useState } from 'react';

/**
 * Courier (Sequel 24/7 Secure) panel on an order: create a shipment, print the stored label, cancel before pickup,
 * refresh tracking, download the proof of delivery, and handle return / exchange requests (approve, book pickup).
 */

type AdminFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface PanelProps {
  orderId: string;
  apiBase: string;
  adminFetch: AdminFetch;
  permissions: readonly string[];
  notify: (message: string) => void;
  onChanged: () => void;
}

interface BoxDraft {
  boxNumber: string;
  lockNumber: string;
  lengthCm: string;
  breadthCm: string;
  heightCm: string;
  grossWeightG: string;
}

const emptyBox = (): BoxDraft => ({ boxNumber: '', lockNumber: '', lengthCm: '', breadthCm: '', heightCm: '', grossWeightG: '' });

const when = (value: unknown) => {
  if (typeof value !== 'string' || !value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
};

const errorText = (data: any, fallback: string): string => {
  const first = data?.details?.errors?.[0];
  return first || data?.message || data?.error || fallback;
};

const readJson = async (res: Response) => {
  try {
    return await res.json();
  } catch {
    return {};
  }
};

const STATUS_BADGE: Record<string, string> = {
  SCREATED: 'mrs-badge-burgundy',
  SCHECKIN: 'mrs-badge-success',
  SLINREC: 'mrs-badge-success',
  SLINORIN: 'mrs-badge-success',
  SLINDEST: 'mrs-badge-success',
  SDELASN: 'mrs-badge-success',
  SDELVD: 'mrs-badge-success',
  SCANCELLED: 'mrs-badge-warning',
};

/** Packages + pickup slot form, shared by "Create shipment" and "Book return pickup". */
function BookingForm({
  slots,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
  testId,
}: {
  slots: string[];
  submitLabel: string;
  busy: boolean;
  onSubmit: (body: unknown) => void;
  onCancel: () => void;
  testId: string;
}) {
  const [count, setCount] = useState(1);
  const [boxes, setBoxes] = useState<BoxDraft[]>([emptyBox()]);
  const [pickUpDate, setPickUpDate] = useState<'Today' | 'Tomorrow'>('Tomorrow');
  const [pickUpTime, setPickUpTime] = useState(slots.includes('10:00-11:00') ? '10:00-11:00' : slots[0] || '');
  const [remark, setRemark] = useState('');

  const setPackages = (n: number) => {
    setCount(n);
    setBoxes((prev) => Array.from({ length: n }, (_, i) => prev[i] ?? emptyBox()));
  };
  const patch = (i: number, key: keyof BoxDraft, value: string) =>
    setBoxes((prev) => prev.map((b, idx) => (idx === i ? { ...b, [key]: value } : b)));

  return (
    <form
      data-testid={testId}
      style={{ marginTop: 10, padding: 14, border: '1px solid var(--mrs-border)', borderRadius: 8, background: 'var(--mrs-blush, #faf6f2)' }}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          pickUpDate,
          pickUpTime,
          ...(remark.trim() ? { remark: remark.trim() } : {}),
          boxes: boxes.map((b) => ({
            boxNumber: b.boxNumber.trim(),
            lockNumber: b.lockNumber.trim(),
            lengthCm: Number(b.lengthCm),
            breadthCm: Number(b.breadthCm),
            heightCm: Number(b.heightCm),
            grossWeightG: Number(b.grossWeightG),
          })),
        });
      }}
    >
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }}>
        <label style={{ fontSize: 12 }}>
          <div className="mrs-label">Number of packages</div>
          <select className="mrs-input" style={{ width: 90 }} value={count} onChange={(e) => setPackages(Number(e.target.value))} aria-label="Number of packages">
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
        <label style={{ fontSize: 12 }}>
          <div className="mrs-label">Pickup day</div>
          <select className="mrs-input" value={pickUpDate} onChange={(e) => setPickUpDate(e.target.value as 'Today' | 'Tomorrow')} aria-label="Pickup day">
            <option value="Today">Today</option>
            <option value="Tomorrow">Tomorrow</option>
          </select>
        </label>
        <label style={{ fontSize: 12 }}>
          <div className="mrs-label">Time slot</div>
          <select className="mrs-input" value={pickUpTime} onChange={(e) => setPickUpTime(e.target.value)} aria-label="Pickup time slot">
            {slots.map((s) => (
              <option key={s} value={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>

      {boxes.map((b, i) => (
        <fieldset key={i} style={{ marginTop: 12, border: '1px solid var(--mrs-border)', borderRadius: 6, padding: 10 }}>
          <legend style={{ fontSize: 12, fontWeight: 600 }}>Package {i + 1}</legend>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8 }}>
            <input className="mrs-input" required maxLength={30} placeholder="Box number" aria-label={`Package ${i + 1} box number`} value={b.boxNumber} onChange={(e) => patch(i, 'boxNumber', e.target.value)} />
            <input className="mrs-input" required maxLength={30} placeholder="Lock number" aria-label={`Package ${i + 1} lock number`} value={b.lockNumber} onChange={(e) => patch(i, 'lockNumber', e.target.value)} />
            <input className="mrs-input" required type="number" min="0.1" step="any" placeholder="Length (cm)" aria-label={`Package ${i + 1} length cm`} value={b.lengthCm} onChange={(e) => patch(i, 'lengthCm', e.target.value)} />
            <input className="mrs-input" required type="number" min="0.1" step="any" placeholder="Breadth (cm)" aria-label={`Package ${i + 1} breadth cm`} value={b.breadthCm} onChange={(e) => patch(i, 'breadthCm', e.target.value)} />
            <input className="mrs-input" required type="number" min="0.1" step="any" placeholder="Height (cm)" aria-label={`Package ${i + 1} height cm`} value={b.heightCm} onChange={(e) => patch(i, 'heightCm', e.target.value)} />
            <input className="mrs-input" required type="number" min="0.1" step="any" placeholder="Gross weight (g)" aria-label={`Package ${i + 1} gross weight g`} value={b.grossWeightG} onChange={(e) => patch(i, 'grossWeightG', e.target.value)} />
          </div>
        </fieldset>
      ))}

      <input className="mrs-input" style={{ marginTop: 10 }} maxLength={120} placeholder="Remark for the courier (optional)" aria-label="Remark" value={remark} onChange={(e) => setRemark(e.target.value)} />
      <p style={{ fontSize: 12, color: 'var(--mrs-muted)', margin: '8px 0 0' }}>
        Jewellery weight (total piece weight, or net gold plus diamond carats) and invoice value are filled in from the order and product records. Cash on delivery is never set.
      </p>
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button className="mrs-btn mrs-btn-gold" type="submit" disabled={busy}>{busy ? 'Booking…' : submitLabel}</button>
        <button className="mrs-btn mrs-btn-secondary" type="button" onClick={onCancel} disabled={busy}>Close</button>
      </div>
    </form>
  );
}

export function ShippingPanel({ orderId, apiBase, adminFetch, permissions, notify, onChanged }: PanelProps) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [returnFormId, setReturnFormId] = useState<string | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [decisionNote, setDecisionNote] = useState('');
  const canManage = permissions.includes('ORDERS_MANAGE');
  const base = `${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}/shipping`;

  const load = useCallback(async () => {
    const res = await adminFetch(base);
    const body = await readJson(res);
    if (!res.ok) {
      setError(errorText(body, 'Could not load courier details.'));
      return;
    }
    setError(null);
    setData(body);
  }, [adminFetch, base]);

  useEffect(() => {
    void load();
  }, [load]);

  async function call(url: string, body: unknown, okMessage: string): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const res = await adminFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
      const out = await readJson(res);
      if (!res.ok) {
        setError(errorText(out, 'The request failed.'));
        return false;
      }
      notify(out.labelStored === false ? `${okMessage} The label could not be saved: contact support before the link expires.` : okMessage);
      await load();
      onChanged();
      return true;
    } catch {
      setError('Could not reach the server.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Open a PDF fetched with the admin session (a plain link would not carry the session). */
  async function openFile(url: string, download?: string) {
    const popup = download ? null : window.open('', '_blank');
    try {
      const res = await adminFetch(url);
      if (!res.ok) {
        popup?.close();
        setError(errorText(await readJson(res), 'File not available.'));
        return;
      }
      const blobUrl = URL.createObjectURL(await res.blob());
      if (download) {
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = download;
        a.click();
      } else if (popup) {
        popup.location.href = blobUrl;
      }
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch {
      popup?.close();
      setError('Could not download the file.');
    }
  }

  if (!data) {
    return error ? <p role="alert" style={{ color: 'var(--mrs-danger, #8a1c1c)', fontSize: 13 }}>{error}</p> : null;
  }
  const shipments: any[] = data.shipments || [];
  const returns: any[] = data.returns || [];
  const hasLiveOutbound = shipments.some((s) => s.direction === 'OUTBOUND' && s.status !== 'SCANCELLED');

  return (
    <div data-testid="shipping-panel" style={{ marginTop: 18 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h4 style={{ margin: 0 }}>Courier shipment · Sequel 24/7 Secure</h4>
        {data.enabled ? (
          <span className={`mrs-badge ${data.environment === 'production' ? 'mrs-badge-success' : 'mrs-badge-warning'}`} data-testid="sequel-env">
            {data.environment === 'production' ? 'PRODUCTION' : 'TEST SERVER'}
          </span>
        ) : (
          <span className="mrs-badge mrs-badge-warning">Not configured</span>
        )}
      </div>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger, #8a1c1c)', fontSize: 13, margin: '8px 0 0' }}>{error}</p> : null}

      {shipments.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--mrs-muted)' }}>
          {data.enabled ? 'No courier shipment yet.' : 'The courier integration is switched off until a Sequel token is configured.'}
        </p>
      ) : null}

      {shipments.map((s) => (
        <div key={s.id} data-testid="shipment-card" style={{ marginTop: 10, padding: 12, border: '1px solid var(--mrs-border)', borderRadius: 8, fontSize: 13 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <strong>{s.direction === 'RETURN' ? 'Return pickup' : 'Outbound'}</strong>
            <span className={`mrs-badge ${STATUS_BADGE[s.status] || 'mrs-badge-burgundy'}`}>{s.statusLabel}</span>
            <span>Docket <code>{s.docketNumber}</code></span>
            {s.brn ? <span>BRN <code>{s.brn}</code></span> : null}
            {s.environment === 'test' ? <span className="mrs-badge mrs-badge-warning">test booking</span> : null}
          </div>
          <div style={{ marginTop: 6, color: 'var(--mrs-muted)' }}>
            Pickup {s.pickUpDate || '—'} {s.pickUpTime || ''} · Estimated delivery {when(s.estimatedDelivery)} · {s.boxes?.length || 0} package(s) · jewellery weight {s.netWeightG} g · value ₹{Number(s.netValueInr).toLocaleString('en-IN')}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
            {s.hasLabel ? (
              <button type="button" className="mrs-btn mrs-btn-gold" onClick={() => openFile(`${apiBase}/api/admin/shipments/${s.id}/label`)}>Print label</button>
            ) : (
              <span style={{ color: 'var(--mrs-warning, #9a6b00)' }}>Label PDF was not saved.</span>
            )}
            {s.hasPod ? (
              <button type="button" className="mrs-btn mrs-btn-secondary" onClick={() => openFile(`${apiBase}/api/admin/shipments/${s.id}/pod`, `pod-${s.docketNumber}.zip`)}>Download proof of delivery</button>
            ) : null}
            {canManage && s.status !== 'SCANCELLED' && s.status !== 'SDELVD' ? (
              <button type="button" className="mrs-btn mrs-btn-secondary" disabled={busy} onClick={() => call(`${apiBase}/api/admin/shipments/${s.id}/refresh`, {}, 'Tracking refreshed.')}>Refresh tracking</button>
            ) : null}
            {canManage && s.canCancel ? (
              <button type="button" className="mrs-btn mrs-btn-secondary" onClick={() => { setCancelId(cancelId === s.id ? null : s.id); setCancelReason(''); }}>Cancel shipment</button>
            ) : null}
          </div>
          {cancelId === s.id ? (
            <form
              style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!window.confirm(`Cancel courier docket ${s.docketNumber}? This can only be done before pickup.`)) return;
                if (await call(`${apiBase}/api/admin/shipments/${s.id}/cancel`, { reason: cancelReason }, 'Shipment cancelled.')) setCancelId(null);
              }}
            >
              <input className="mrs-input" style={{ flex: 1, minWidth: 220 }} required minLength={3} maxLength={200} placeholder="Reason for cancelling" aria-label="Cancellation reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
              <button className="mrs-btn mrs-btn-gold" type="submit" disabled={busy}>Confirm cancel</button>
            </form>
          ) : null}
          {s.cancelReason ? <div style={{ marginTop: 6 }}>Cancelled: {s.cancelReason}</div> : null}
          {(s.trackingEvents || []).length ? (
            <ol style={{ margin: '10px 0 0', paddingLeft: 18 }}>
              {s.trackingEvents.map((ev: any, i: number) => (
                <li key={i}>
                  {when(ev.at)} · {ev.description}{ev.location ? ` · ${ev.location}` : ''}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ))}

      {canManage && data.canBook && !hasLiveOutbound ? (
        showForm ? (
          <BookingForm
            testId="create-shipment-form"
            slots={data.slots || []}
            submitLabel="Create shipment"
            busy={busy}
            onCancel={() => setShowForm(false)}
            onSubmit={async (body) => {
              if (await call(`${base}/book`, body, 'Shipment booked and label saved.')) setShowForm(false);
            }}
          />
        ) : (
          <button type="button" className="mrs-btn mrs-btn-gold" style={{ marginTop: 10 }} data-testid="open-shipment-form" onClick={() => setShowForm(true)}>
            Create shipment
          </button>
        )
      ) : null}

      {returns.length || data.returnEligibility?.eligible ? (
        <div style={{ marginTop: 18 }} data-testid="returns-section">
          <h4 style={{ margin: '0 0 6px' }}>Returns / exchange (7-day policy)</h4>
          {returns.length === 0 ? (
            <p style={{ fontSize: 13, color: 'var(--mrs-muted)' }}>No request from the customer. Open until {when(data.returnEligibility?.deadline)}.</p>
          ) : null}
          {returns.map((r) => (
            <div key={r.id} style={{ marginTop: 8, padding: 12, border: '1px solid var(--mrs-border)', borderRadius: 8, fontSize: 13 }}>
              <strong>{r.kind === 'EXCHANGE' ? 'Exchange' : 'Return'}</strong> · <span className="mrs-badge mrs-badge-burgundy">{r.status.replace('_', ' ')}</span> · requested {when(r.createdAt)} by {r.requestedBy}
              <div style={{ marginTop: 4 }}>“{r.reason}”</div>
              {r.decisionNote ? <div style={{ color: 'var(--mrs-muted)' }}>Decision note: {r.decisionNote}</div> : null}
              {canManage && r.status === 'REQUESTED' ? (
                <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                  <input className="mrs-input" style={{ flex: 1, minWidth: 200 }} maxLength={500} placeholder="Note (optional)" aria-label="Decision note" value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)} />
                  <button type="button" className="mrs-btn mrs-btn-gold" disabled={busy} onClick={() => call(`${apiBase}/api/admin/returns/${r.id}/decision`, { decision: 'APPROVED', note: decisionNote || undefined }, 'Return approved.')}>Approve</button>
                  <button type="button" className="mrs-btn mrs-btn-secondary" disabled={busy} onClick={() => call(`${apiBase}/api/admin/returns/${r.id}/decision`, { decision: 'REJECTED', note: decisionNote || undefined }, 'Return rejected.')}>Reject</button>
                </div>
              ) : null}
              {canManage && r.status === 'APPROVED' ? (
                returnFormId === r.id ? (
                  <BookingForm
                    testId="return-pickup-form"
                    slots={data.slots || []}
                    submitLabel="Book return pickup"
                    busy={busy}
                    onCancel={() => setReturnFormId(null)}
                    onSubmit={async (body) => {
                      if (await call(`${apiBase}/api/admin/returns/${r.id}/book-pickup`, body, 'Return pickup booked.')) setReturnFormId(null);
                    }}
                  />
                ) : (
                  <button type="button" className="mrs-btn mrs-btn-gold" style={{ marginTop: 8 }} data-testid="open-return-form" onClick={() => setReturnFormId(r.id)}>Book return pickup</button>
                )
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
