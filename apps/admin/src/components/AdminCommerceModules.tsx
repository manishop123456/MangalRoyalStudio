'use client';

import React, { useCallback, useEffect, useState } from 'react';

/**
 * Admin screens for customer accounts and orders: order list/detail with the forward-only status flow,
 * customer directory with profile detail, purchase testers, account deletion requests, invoice (GST)
 * settings and the today / this-month dashboard summary. Every write goes to an audited API route.
 */

type AdminFetch = (input: string, init?: RequestInit) => Promise<Response>;

interface CommonProps {
  apiBase: string;
  adminFetch: AdminFetch;
  permissions: readonly string[];
  notify: (message: string) => void;
}

const STATUS_LABELS: Record<string, string> = {
  CONFIRMED: 'Confirmed',
  IN_PRODUCTION: 'In production',
  READY: 'Ready',
  SHIPPED: 'Shipped',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

function inr(value: unknown): string {
  const n = Number(value ?? 0);
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(
    Number.isFinite(n) ? n : 0
  );
}

function when(value: unknown): string {
  if (typeof value !== 'string' || !value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
}

async function readJson(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

function errorText(data: any, fallback: string): string {
  if (data?.fieldErrors && typeof data.fieldErrors === 'object') {
    return Object.entries(data.fieldErrors)
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ');
  }
  return data?.message || data?.error || fallback;
}

function statusBadgeClass(status: string): string {
  if (/Delivered|Paid|Confirmed|Shipped|Ready|In production/.test(status)) return 'mrs-badge-success';
  if (/Cancelled|Refunded|failed/i.test(status)) return 'mrs-badge-danger';
  return 'mrs-badge-warning';
}

// ---------------------------------------------------------------------------------------------------------------
// Dashboard summary (today / this month, India time)
// ---------------------------------------------------------------------------------------------------------------

export function DashboardSummaryCards({ apiBase, adminFetch, permissions }: Omit<CommonProps, 'notify'>) {
  const [summary, setSummary] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const allowed = permissions.includes('ORDERS_VIEW');

  useEffect(() => {
    if (!allowed) return;
    adminFetch(`${apiBase}/api/admin/dashboard/summary`)
      .then(async (res) => {
        const data = await readJson(res);
        if (!res.ok) throw new Error(errorText(data, 'Could not load the summary.'));
        setSummary(data);
      })
      .catch((err: Error) => setError(err.message));
  }, [allowed, apiBase, adminFetch]);

  if (!allowed) return null;
  const periods: Array<[string, any]> = [
    ['Today', summary?.today],
    ['This month', summary?.thisMonth],
  ];
  return (
    <div className="mrs-card" data-testid="dashboard-summary" style={{ marginBottom: 16 }}>
      <div className="mrs-card-header">
        <h2 className="mrs-card-title">Orders, revenue & new customers</h2>
        <span style={{ fontSize: 12, color: 'var(--mrs-muted)' }}>India time · revenue counts paid orders only</span>
      </div>
      {error ? (
        <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
          {periods.flatMap(([label, p]) => [
            <Kpi key={`${label}-o`} label={`${label}: orders`} value={p ? String(p.orders) : '…'} sub={p ? `${p.paidOrders} paid` : ''} />,
            <Kpi key={`${label}-r`} label={`${label}: revenue`} value={p ? inr(p.revenueInr) : '…'} />,
            <Kpi key={`${label}-c`} label={`${label}: new customers`} value={p ? String(p.newCustomers) : '…'} />,
          ])}
        </div>
      )}
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div style={{ padding: 14, border: '1px solid var(--mrs-border)', borderRadius: 10, background: 'var(--mrs-card-bg)' }}>
      <div style={{ fontSize: 11.5, color: 'var(--mrs-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, marginTop: 4 }}>{value}</div>
      {sub ? <div style={{ fontSize: 11.5, color: 'var(--mrs-muted)' }}>{sub}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------------------------------------------

export function OrdersModule({ apiBase, adminFetch, permissions, notify }: CommonProps) {
  const [orders, setOrders] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [payment, setPayment] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    const order = new URLSearchParams(window.location.search).get('order');
    if (order && /^[a-zA-Z0-9_-]+$/.test(order)) setSelectedId(order);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const pageSize = 25;

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search.trim()) q.set('search', search.trim());
    if (status) q.set('status', status);
    if (payment) q.set('paymentStatus', payment);
    if (dateFrom) q.set('dateFrom', new Date(`${dateFrom}T00:00:00+05:30`).toISOString());
    if (dateTo) q.set('dateTo', new Date(`${dateTo}T23:59:59+05:30`).toISOString());
    const res = await adminFetch(`${apiBase}/api/admin/orders?${q}`);
    const data = await readJson(res);
    if (!res.ok) {
      setError(errorText(data, 'Could not load orders.'));
      return;
    }
    setError(null);
    setOrders(data.orders || []);
    setTotal(Number(data.total ?? data.totalItems ?? (data.orders || []).length));
  }, [adminFetch, apiBase, page, search, status, payment, dateFrom, dateTo]);

  useEffect(() => {
    load();
  }, [load]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="mrs-card" data-testid="orders-module">
      <div className="mrs-card-header">
        <h2 className="mrs-card-title">Orders</h2>
      </div>
      <form
        style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}
        onSubmit={(e) => {
          e.preventDefault();
          setPage(1);
          load();
        }}
      >
        <input className="mrs-input" style={{ maxWidth: 240 }} placeholder="Order #, name or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search orders" />
        <select className="mrs-input" style={{ maxWidth: 170 }} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} aria-label="Fulfilment status">
          <option value="">All fulfilment</option>
          {['UNFULFILLED', 'CONFIRMED', 'IN_PRODUCTION', 'READY', 'SHIPPED', 'DELIVERED', 'CANCELLED'].map((s) => (
            <option key={s} value={s}>{STATUS_LABELS[s] || 'Awaiting confirmation'}</option>
          ))}
        </select>
        <select className="mrs-input" style={{ maxWidth: 160 }} value={payment} onChange={(e) => { setPayment(e.target.value); setPage(1); }} aria-label="Payment status">
          <option value="">All payments</option>
          {['PENDING', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'].map((s) => (
            <option key={s} value={s}>{s.replace('_', ' ').toLowerCase()}</option>
          ))}
        </select>
        <label style={{ fontSize: 12 }}>From <input className="mrs-input" type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setPage(1); }} /></label>
        <label style={{ fontSize: 12 }}>To <input className="mrs-input" type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setPage(1); }} /></label>
        <button className="mrs-btn mrs-btn-secondary" type="submit">Search</button>
      </form>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead>
            <tr>
              <th>Order #</th>
              <th>Placed</th>
              <th>Customer</th>
              <th>Payment</th>
              <th>Fulfilment</th>
              <th>Total</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {orders.length === 0 ? (
              <tr><td colSpan={7} style={{ color: 'var(--mrs-muted)' }}>No orders match.</td></tr>
            ) : (
              orders.map((o) => (
                <tr key={o.id} style={selectedId === o.id ? { background: 'var(--mrs-blush)' } : undefined}>
                  <td><strong>{o.orderNumber}</strong></td>
                  <td>{when(o.placedAt)}</td>
                  <td>
                    <div>{o.customerName}</div>
                    <div style={{ fontSize: 11.5, color: 'var(--mrs-muted)' }}>{o.customerEmail}</div>
                  </td>
                  <td>{o.financialStatus}</td>
                  <td>{STATUS_LABELS[o.fulfillmentStatus] || o.fulfillmentStatus}</td>
                  <td><strong>{inr(o.totalPriceInr)}</strong></td>
                  <td>
                    <button type="button" className="mrs-btn mrs-btn-secondary" style={{ padding: '2px 10px', fontSize: 11 }} onClick={() => setSelectedId(o.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: 12 }}>
        <button type="button" className="mrs-btn mrs-btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Prev</button>
        <span>Page {page} of {pages} · {total} orders</span>
        <button type="button" className="mrs-btn mrs-btn-secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next ›</button>
      </div>
      {selectedId ? (
        <OrderDetail
          key={selectedId}
          orderId={selectedId}
          apiBase={apiBase}
          adminFetch={adminFetch}
          permissions={permissions}
          notify={notify}
          onChanged={load}
          onClose={() => setSelectedId(null)}
        />
      ) : null}
    </div>
  );
}

function OrderDetail({
  orderId,
  apiBase,
  adminFetch,
  permissions,
  notify,
  onChanged,
  onClose,
}: CommonProps & { orderId: string; onChanged: () => void; onClose: () => void }) {
  const [detail, setDetail] = useState<any>(null);
  const [workflow, setWorkflow] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [nextStatus, setNextStatus] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [tracking, setTracking] = useState('');
  const [carrier, setCarrier] = useState('');
  const [note, setNote] = useState('');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [refundRestock, setRefundRestock] = useState(true);
  const [busy, setBusy] = useState(false);
  const canManage = permissions.includes('ORDERS_MANAGE');

  const load = useCallback(async () => {
    const [dRes, wRes] = await Promise.all([
      adminFetch(`${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}`),
      adminFetch(`${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}/workflow`),
    ]);
    const [d, w] = await Promise.all([readJson(dRes), readJson(wRes)]);
    if (!dRes.ok || !wRes.ok) {
      setError(errorText(dRes.ok ? w : d, 'Could not load the order.'));
      return;
    }
    setDetail(d);
    setWorkflow(w);
    setNextStatus((w.allowedNext || []).find((s: string) => s !== 'CANCELLED') || w.allowedNext?.[0] || '');
  }, [adminFetch, apiBase, orderId]);

  useEffect(() => {
    load();
  }, [load]);

  async function submitStatus(e: React.FormEvent) {
    e.preventDefault();
    if (!nextStatus) return;
    const label = STATUS_LABELS[nextStatus] || nextStatus;
    if (!window.confirm(`Change order ${detail?.order?.orderNumber} to "${label}"?${nextStatus === 'SHIPPED' ? ' The customer will be emailed the tracking number.' : ''}`)) return;
    setBusy(true);
    try {
      const res = await adminFetch(`${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          note: statusNote.trim() || undefined,
          trackingNumber: nextStatus === 'SHIPPED' ? tracking.trim() || undefined : undefined,
          carrier: nextStatus === 'SHIPPED' ? carrier.trim() || undefined : undefined,
        }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(errorText(data, 'Status change refused.'));
      notify(`Order status: ${data.status}${data.email ? ` (email: ${data.email})` : ''}.`);
      setStatusNote('');
      setTracking('');
      setCarrier('');
      await load();
      onChanged();
    } catch (err: any) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitNote(e: React.FormEvent) {
    e.preventDefault();
    if (!note.trim()) return;
    setBusy(true);
    try {
      const res = await adminFetch(`${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: note.trim() }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(errorText(data, 'Could not add the note.'));
      setNote('');
      setWorkflow((w: any) => ({ ...w, events: data.events }));
    } catch (err: any) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function submitRefund(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(refundAmount);
    if (!(amount > 0) || refundReason.trim().length < 3) return;
    const message =
      `Refund ${inr(amount)} on order ${detail?.order?.orderNumber} through Razorpay?\n\n` +
      'Razorpay sends the money back to the customer. This cannot be undone.' +
      (refundRestock ? '\nThe piece(s) will be put back in stock.' : '');
    if (!window.confirm(message)) return;
    setBusy(true);
    try {
      const res = await adminFetch(`${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, amountInr: amount.toFixed(2), reason: refundReason.trim(), restockItems: refundRestock }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(errorText(data, 'Refund refused.'));
      notify(`Refund ${data.refund?.providerRefundId} ${data.refund?.status === 'PROCESSED' ? 'processed' : 'initiated (Razorpay will confirm)'}.`);
      setRefundAmount('');
      setRefundReason('');
      await load();
      onChanged();
    } catch (err: any) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function resendEmail(type: string) {
    if (!window.confirm('Check the mailbox first. A queued message may already have arrived. Resend this email?')) return;
    setBusy(true);
    try {
      const response = await adminFetch(`${apiBase}/api/admin/orders/${encodeURIComponent(orderId)}/resend-email`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type }),
      });
      notify(response.ok ? 'Email sent.' : errorText(await readJson(response), 'Could not resend email.'));
      await load();
    } catch {
      notify('Delivery status unknown. Refresh the order before retrying.');
    } finally {
      setBusy(false);
    }
  }

  if (error) return <p role="alert" style={{ color: 'var(--mrs-danger)', marginTop: 16 }}>{error}</p>;
  if (!detail || !workflow) return <p style={{ marginTop: 16 }}>Loading order…</p>;
  const order = detail.order;
  const payment = (detail.payments || [])[0];
  const refundedSoFar = (detail.refunds || [])
    .filter((r: any) => r.status !== 'FAILED')
    .reduce((sum: number, r: any) => sum + Number(r.amountInr), 0);
  const refundable = Math.max(0, Number(order.totalPriceInr) - refundedSoFar);
  const canRefund = canManage && ['PAID', 'PARTIALLY_REFUNDED'].includes(order.financialStatus) && refundable > 0.009;
  return (
    <section data-testid="order-detail" style={{ marginTop: 20, padding: 18, border: '1px solid var(--mrs-border)', borderRadius: 10 }}>
      <div className="mrs-card-header">
        <div>
          <h3 className="mrs-card-title">Order {order.orderNumber}</h3>
          <div style={{ fontSize: 12, color: 'var(--mrs-muted)' }}>Placed {when(order.placedAt)}</div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className={`mrs-badge ${statusBadgeClass(workflow.status)}`} data-testid="admin-order-status">{workflow.status}</span>
          <a className="mrs-btn mrs-btn-secondary" style={{ textDecoration: 'none' }} href={`${apiBase}/api/admin/orders/${encodeURIComponent(order.id)}/invoice`} target="_blank" rel="noreferrer">Invoice</a>
          <button type="button" className="mrs-btn mrs-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12, fontSize: 13 }}>
        <div>
          {canManage && detail.retryableEmails?.map((type: string) => (
            <button key={type} type="button" className="mrs-btn mrs-btn-secondary" disabled={busy}
              onClick={() => resendEmail(type)}>
              Resend email · {type === 'NEW_ORDER' ? 'Store' : 'Customer'}
            </button>
          ))}
          <div className="mrs-label">Customer</div>
          <div>{order.customerName}</div>
          <div>{order.customerEmail}</div>
          <div>{order.customerPhone || '—'}</div>
        </div>
        <div>
          <div className="mrs-label">Shipping address</div>
          <div>{[order.shippingCity, order.shippingState, order.shippingPincode].filter(Boolean).join(', ') || '—'}</div>
          <div className="mrs-label" style={{ marginTop: 8 }}>Buyer PAN</div>
          <div>{order.buyerPan || 'Not collected'}</div>
        </div>
        <div>
          <div className="mrs-label">Payment</div>
          <div>{order.financialStatus} · {order.paymentGateway || '—'}</div>
          <div>Razorpay payment ID: <code>{order.razorpayPaymentId || payment?.providerPaymentId || '—'}</code></div>
          <div>Razorpay order ID: <code>{order.razorpayOrderId || '—'}</code></div>
        </div>
        <div>
          <div className="mrs-label">Shipping</div>
          <div>Tracking: {workflow.tracking?.trackingNumber || '—'}{workflow.tracking?.carrier ? ` (${workflow.tracking.carrier})` : ''}</div>
          <div>Refunds: {(detail.refunds || []).length ? '' : 'none'}</div>
          {(detail.refunds || []).map((r: any) => (
            <div key={r.id} style={{ fontSize: 12 }}>
              {inr(r.amountInr)} · {r.status} · {when(r.processedAt)} · <code>{r.providerRefundId}</code>{r.reason ? ` · ${r.reason}` : ''}
            </div>
          ))}
        </div>
      </div>

      <h4 style={{ margin: '18px 0 8px' }}>Items and price snapshot at purchase</h4>
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead>
            <tr><th>SKU</th><th>Item</th><th>Qty</th><th>Metal</th><th>Diamond ct</th><th>Price at purchase</th><th>Breakup</th></tr>
          </thead>
          <tbody>
            {(order.lineItems || []).map((li: any, i: number) => (
              <tr key={`${li.sku}-${i}`}>
                <td><code>{li.sku}</code></td>
                <td>{li.title}</td>
                <td>{li.quantity}</td>
                <td>{li.metalPurity || '—'}</td>
                <td>{li.diamondCarats || '—'}</td>
                <td><strong>{inr(li.purchaseTimePriceInr)}</strong></td>
                <td>
                  {li.priceBreakup ? (
                    <details data-testid="line-breakup">
                      <summary>View</summary>
                      <LineBreakup b={li.priceBreakup} />
                    </details>
                  ) : (
                    <span style={{ color: 'var(--mrs-muted)' }}>{li.customizationSnapshot ? 'Bespoke quote (see selections)' : 'Not recorded (order placed before line snapshots)'}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 13, marginTop: 6 }}>
        Subtotal {inr(order.subtotalPriceInr)} · GST {inr(order.totalTaxInr)} · <strong>Total {inr(order.totalPriceInr)}</strong>
      </div>

      {canManage ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16, marginTop: 18 }}>
          <form onSubmit={submitStatus} data-testid="status-form">
            <h4 style={{ margin: '0 0 8px' }}>Update status</h4>
            {workflow.allowedNext?.length ? (
              <>
                <select className="mrs-input" value={nextStatus} onChange={(e) => setNextStatus(e.target.value)} aria-label="Next status">
                  {workflow.allowedNext.map((s: string) => (
                    <option key={s} value={s}>{STATUS_LABELS[s] || s}</option>
                  ))}
                </select>
                {nextStatus === 'SHIPPED' ? (
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <input className="mrs-input" required placeholder="Tracking number" value={tracking} onChange={(e) => setTracking(e.target.value)} />
                    <input className="mrs-input" placeholder="Carrier" value={carrier} onChange={(e) => setCarrier(e.target.value)} />
                  </div>
                ) : null}
                <textarea className="mrs-input" style={{ marginTop: 8 }} rows={2} maxLength={500} placeholder="Note (optional)" value={statusNote} onChange={(e) => setStatusNote(e.target.value)} />
                <button className="mrs-btn mrs-btn-gold" style={{ marginTop: 8 }} type="submit" disabled={busy}>Save status</button>
              </>
            ) : (
              <p style={{ color: 'var(--mrs-muted)', fontSize: 13 }}>
                {order.financialStatus === 'PENDING' ? 'Waiting for payment. Production steps unlock once the order is paid.' : 'No further status changes.'}
              </p>
            )}
          </form>
          <form onSubmit={submitNote}>
            <h4 style={{ margin: '0 0 8px' }}>Add an internal note</h4>
            <textarea className="mrs-input" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Internal note" />
            <button className="mrs-btn mrs-btn-secondary" style={{ marginTop: 8 }} type="submit" disabled={busy || !note.trim()}>Add note</button>
          </form>
          {canRefund ? (
            <form onSubmit={submitRefund} data-testid="refund-form">
              <h4 style={{ margin: '0 0 8px' }}>Refund through Razorpay</h4>
              <div style={{ fontSize: 12, color: 'var(--mrs-muted)', marginBottom: 6 }}>
                Refundable: {inr(refundable)}{refundedSoFar > 0 ? ` (already refunded ${inr(refundedSoFar)})` : ''}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <input className="mrs-input" type="number" min="1" step="0.01" max={refundable.toFixed(2)} required placeholder="Amount (₹)" aria-label="Refund amount" value={refundAmount} onChange={(e) => setRefundAmount(e.target.value)} />
                <button type="button" className="mrs-btn mrs-btn-secondary" onClick={() => setRefundAmount(refundable.toFixed(2))}>Full</button>
              </div>
              <input className="mrs-input" style={{ marginTop: 8 }} required minLength={3} maxLength={300} placeholder="Reason" aria-label="Refund reason" value={refundReason} onChange={(e) => setRefundReason(e.target.value)} />
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13, marginTop: 8 }}>
                <input type="checkbox" checked={refundRestock} onChange={(e) => setRefundRestock(e.target.checked)} /> Put the piece(s) back in stock
              </label>
              <button className="mrs-btn mrs-btn-gold" style={{ marginTop: 8 }} type="submit" disabled={busy}>Refund</button>
            </form>
          ) : null}
        </div>
      ) : null}

      <h4 style={{ margin: '18px 0 8px' }}>Timeline</h4>
      {(workflow.events || []).length === 0 ? (
        <p style={{ color: 'var(--mrs-muted)', fontSize: 13 }}>No status changes or notes yet.</p>
      ) : (
        <ol style={{ fontSize: 13, paddingLeft: 18 }} data-testid="order-timeline">
          {[...workflow.events].reverse().map((ev: any) => (
            <li key={ev.id} style={{ marginBottom: 6 }}>
              <strong>{when(ev.createdAt)}</strong> · {ev.actorEmail} ·{' '}
              {ev.fromStatus === ev.toStatus ? 'Note' : `${STATUS_LABELS[ev.fromStatus] || ev.fromStatus} → ${STATUS_LABELS[ev.toStatus] || ev.toStatus}`}
              {ev.trackingNumber ? ` · tracking ${ev.trackingNumber}${ev.carrier ? ` (${ev.carrier})` : ''}` : ''}
              {ev.note ? <div style={{ color: 'var(--mrs-muted)' }}>{ev.note}</div> : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------------------------------------------

export function CustomersModule({ apiBase, adminFetch, permissions, notify }: CommonProps) {
  const [customers, setCustomers] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pageSize = 25;

  const load = useCallback(async () => {
    const q = new URLSearchParams({ page: String(page), pageSize: String(pageSize), sortBy: 'createdAt' });
    if (search.trim()) q.set('search', search.trim());
    const res = await adminFetch(`${apiBase}/api/admin/customers?${q}`);
    const data = await readJson(res);
    if (!res.ok) {
      setError(errorText(data, 'Could not load customers.'));
      return;
    }
    setError(null);
    setCustomers(data.customers || []);
    setTotal(Number(data.total ?? data.totalItems ?? (data.customers || []).length));
  }, [adminFetch, apiBase, page, search]);

  useEffect(() => {
    load();
  }, [load]);

  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="mrs-card" data-testid="customers-module">
      <div className="mrs-card-header">
        <h2 className="mrs-card-title">Customers</h2>
      </div>
      <form style={{ display: 'flex', gap: 8, marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); setPage(1); load(); }}>
        <input className="mrs-input" style={{ maxWidth: 300 }} placeholder="Name, email, phone or city" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search customers" />
        <button className="mrs-btn mrs-btn-secondary" type="submit">Search</button>
      </form>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead>
            <tr><th>Name</th><th>Email</th><th>Phone</th><th>Signed up</th><th>Method</th><th>Email verified</th><th>Orders</th><th /></tr>
          </thead>
          <tbody>
            {customers.length === 0 ? (
              <tr><td colSpan={8} style={{ color: 'var(--mrs-muted)' }}>No customers yet.</td></tr>
            ) : (
              customers.map((c) => (
                <tr key={c.id} style={selected === c.id ? { background: 'var(--mrs-blush)' } : undefined}>
                  <td><strong>{`${c.firstName || ''} ${c.lastName || ''}`.trim() || '—'}</strong></td>
                  <td>{c.email}</td>
                  <td>{c.phone || '—'}</td>
                  <td>{when(c.createdAt)}</td>
                  <td>{c.signUpMethod || '—'}</td>
                  <td>{c.emailVerified ? 'Yes' : 'No'}</td>
                  <td>{c.totalOrdersCount ?? 0}</td>
                  <td>
                    <button type="button" className="mrs-btn mrs-btn-secondary" style={{ padding: '2px 10px', fontSize: 11 }} onClick={() => setSelected(c.id)}>Open</button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: 12 }}>
        <button type="button" className="mrs-btn mrs-btn-secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹ Prev</button>
        <span>Page {page} of {pages} · {total} customers</span>
        <button type="button" className="mrs-btn mrs-btn-secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next ›</button>
      </div>
      {selected ? (
        <CustomerDetail key={selected} customerId={selected} apiBase={apiBase} adminFetch={adminFetch} permissions={permissions} notify={notify} onClose={() => setSelected(null)} />
      ) : null}
    </div>
  );
}

function CustomerDetail({ customerId, apiBase, adminFetch, permissions, notify, onClose }: CommonProps & { customerId: string; onClose: () => void }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const canManageTesters = permissions.includes('SETTINGS_MANAGE') && permissions.includes('CUSTOMERS_PII_VIEW');
  const canResetPassword = permissions.includes('USERS_MANAGE');
  const [resetLink, setResetLink] = useState<{ url: string; expiresAt: string } | null>(null);

  async function generateResetLink() {
    const c = data.customer;
    if (!window.confirm(`Create a one-time password reset link for ${c.email}?\n\nIt works once, for 30 minutes. Send it only to the customer's registered mobile number on WhatsApp. Any earlier link stops working.`)) return;
    const res = await adminFetch(`${apiBase}/api/admin/customers/${encodeURIComponent(customerId)}/reset-link`, { method: 'POST' });
    const body = await readJson(res);
    if (!res.ok) notify(errorText(body, 'Could not create a reset link.'));
    else setResetLink(body);
  }

  const load = useCallback(async () => {
    const res = await adminFetch(`${apiBase}/api/admin/customers/${encodeURIComponent(customerId)}/profile`);
    const body = await readJson(res);
    if (!res.ok) setError(errorText(body, 'Could not load the customer.'));
    else setData(body);
  }, [adminFetch, apiBase, customerId]);

  useEffect(() => {
    load();
  }, [load]);

  async function toggleTester() {
    const c = data.customer;
    const adding = !c.purchaseTester;
    if (!window.confirm(adding ? `Let ${c.email} see online buying (test mode)?` : `Remove ${c.email} from purchase testers?`)) return;
    const res = adding
      ? await adminFetch(`${apiBase}/api/admin/purchase-testers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: c.email }),
        })
      : await adminFetch(`${apiBase}/api/admin/purchase-testers/${encodeURIComponent(c.email)}`, { method: 'DELETE' });
    const body = await readJson(res);
    if (!res.ok) notify(errorText(body, 'Could not update testers.'));
    else {
      notify(adding ? 'Added to purchase testers.' : 'Removed from purchase testers.');
      load();
    }
  }

  if (error) return <p role="alert" style={{ color: 'var(--mrs-danger)', marginTop: 16 }}>{error}</p>;
  if (!data) return <p style={{ marginTop: 16 }}>Loading customer…</p>;
  const c = data.customer;
  return (
    <section data-testid="customer-detail" style={{ marginTop: 20, padding: 18, border: '1px solid var(--mrs-border)', borderRadius: 10 }}>
      <div className="mrs-card-header">
        <h3 className="mrs-card-title">{`${c.firstName} ${c.lastName}`.trim()}</h3>
        <div style={{ display: 'flex', gap: 8 }}>
          {canManageTesters ? (
            <button type="button" className="mrs-btn mrs-btn-secondary" onClick={toggleTester}>
              {c.purchaseTester ? 'Remove from testers' : 'Add to purchase testers'}
            </button>
          ) : null}
          {canResetPassword && c.isActive ? (
            <button type="button" className="mrs-btn mrs-btn-secondary" onClick={generateResetLink} data-testid="generate-reset-link">
              Generate reset link
            </button>
          ) : null}
          <button type="button" className="mrs-btn mrs-btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
      {resetLink ? (
        <div data-testid="reset-link" style={{ margin: '0 0 14px', padding: 12, border: '1px dashed var(--mrs-border)', borderRadius: 8, fontSize: 13 }}>
          <div className="mrs-label">One-time reset link (expires {when(resetLink.expiresAt)})</div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
            <input className="mrs-input" readOnly value={resetLink.url} aria-label="Reset link" onFocus={(e) => e.currentTarget.select()} />
            <button
              type="button"
              className="mrs-btn mrs-btn-secondary"
              onClick={() => navigator.clipboard.writeText(resetLink.url).then(() => notify('Reset link copied.'), () => notify('Copy failed; select the link and copy it.'))}
            >
              Copy
            </button>
          </div>
          <div style={{ color: 'var(--mrs-muted)', marginTop: 6 }}>Send it on WhatsApp to the mobile number on this account only. It is not shown again.</div>
        </div>
      ) : null}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, fontSize: 13 }}>
        <div><div className="mrs-label">Email</div>{c.email} {c.emailVerified ? '(verified)' : '(not verified)'}</div>
        <div><div className="mrs-label">Phone</div>{c.phone || '—'}</div>
        <div><div className="mrs-label">Signed up</div>{when(c.createdAt)}<div style={{ color: 'var(--mrs-muted)' }}>{c.signUpMethod || ''}</div></div>
        <div><div className="mrs-label">Account</div>{c.isActive ? 'Active' : 'Disabled'} · tester: {c.purchaseTester ? 'yes' : 'no'}</div>
        <div><div className="mrs-label">PAN</div>{c.pan || 'Not on file'}</div>
        <div><div className="mrs-label">Orders</div>{c.totalOrdersCount ?? 0}{c.totalSpentInr !== undefined ? ` · ${inr(c.totalSpentInr)}` : ''}</div>
      </div>
      <h4 style={{ margin: '16px 0 6px' }}>Saved addresses</h4>
      {(data.addresses || []).length === 0 ? (
        <p style={{ color: 'var(--mrs-muted)', fontSize: 13 }}>None saved.</p>
      ) : (
        <ul style={{ fontSize: 13, paddingLeft: 18 }}>
          {data.addresses.map((a: any) => (
            <li key={a.id}>
              {[a.fullName, a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(', ')}
              {a.isDefault ? ' (default)' : ''}
            </li>
          ))}
        </ul>
      )}
      <h4 style={{ margin: '16px 0 6px' }}>Wishlist</h4>
      {(data.wishlist || []).length === 0 ? (
        <p style={{ color: 'var(--mrs-muted)', fontSize: 13 }}>Empty.</p>
      ) : (
        <ul style={{ fontSize: 13, paddingLeft: 18 }} data-testid="customer-wishlist">
          {data.wishlist.map((w: any) => (
            <li key={w.sku || w.handle}>
              {w.title || w.handle} {w.sku ? <code>{w.sku}</code> : null}
              {w.status !== 'ACTIVE' ? <span style={{ color: 'var(--mrs-muted)' }}> (no longer listed)</span> : null}
            </li>
          ))}
        </ul>
      )}
      <h4 style={{ margin: '16px 0 6px' }}>Orders</h4>
      {(data.orders || []).length === 0 ? (
        <p style={{ color: 'var(--mrs-muted)', fontSize: 13 }}>No orders.</p>
      ) : (
        <ul style={{ fontSize: 13, paddingLeft: 18 }}>
          {data.orders.map((o: any) => (
            <li key={o.id}>{o.orderNumber} · {when(o.placedAt)} · {o.status} · {inr(o.totalPriceInr)}</li>
          ))}
        </ul>
      )}
      {(data.deletionRequests || []).length ? (
        <p style={{ fontSize: 13, color: 'var(--mrs-danger)' }}>
          Deletion request: {data.deletionRequests.map((d: any) => `${d.status} (${when(d.requestedAt)})`).join(', ')}
        </p>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Purchase testers
// ---------------------------------------------------------------------------------------------------------------

export function PurchaseTestersModule({ apiBase, adminFetch, notify }: CommonProps) {
  const [testers, setTesters] = useState<any[]>([]);
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await adminFetch(`${apiBase}/api/admin/purchase-testers`);
    const data = await readJson(res);
    if (!res.ok) setError(errorText(data, 'Could not load testers.'));
    else setTesters(data.testers || []);
  }, [adminFetch, apiBase]);

  useEffect(() => {
    load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const res = await adminFetch(`${apiBase}/api/admin/purchase-testers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), note: note.trim() || undefined }),
    });
    const data = await readJson(res);
    if (!res.ok) return notify(errorText(data, 'Could not add the tester.'));
    setTesters(data.testers || []);
    setEmail('');
    setNote('');
    notify('Tester added.');
  }

  async function remove(addr: string) {
    if (!window.confirm(`Remove ${addr} from purchase testers?`)) return;
    const res = await adminFetch(`${apiBase}/api/admin/purchase-testers/${encodeURIComponent(addr)}`, { method: 'DELETE' });
    const data = await readJson(res);
    if (!res.ok) return notify(errorText(data, 'Could not remove the tester.'));
    setTesters(data.testers || []);
  }

  return (
    <div className="mrs-card" data-testid="testers-module">
      <div className="mrs-card-header">
        <div>
          <h2 className="mrs-card-title">Purchase testers</h2>
          <p style={{ fontSize: 13, color: 'var(--mrs-muted)', marginTop: 4 }}>
            While online checkout is in test mode, only signed-in accounts with these emails see Add to bag / Buy now.
            Everyone else stays in enquiry mode.
          </p>
        </div>
      </div>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      <form onSubmit={add} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input className="mrs-input" style={{ maxWidth: 280 }} type="email" required placeholder="Account email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Tester email" />
        <input className="mrs-input" style={{ maxWidth: 260 }} placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Tester note" />
        <button className="mrs-btn mrs-btn-gold" type="submit">Add tester</button>
      </form>
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead><tr><th>Email</th><th>Note</th><th>Added by</th><th>Added</th><th /></tr></thead>
          <tbody>
            {testers.length === 0 ? (
              <tr><td colSpan={5} style={{ color: 'var(--mrs-muted)' }}>No testers yet.</td></tr>
            ) : (
              testers.map((t) => (
                <tr key={t.email}>
                  <td>{t.email}</td>
                  <td>{t.note || '—'}</td>
                  <td>{t.addedBy || '—'}</td>
                  <td>{when(t.createdAt)}</td>
                  <td><button type="button" className="mrs-btn mrs-btn-secondary" style={{ padding: '2px 10px', fontSize: 11 }} onClick={() => remove(t.email)}>Remove</button></td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Account deletion requests
// ---------------------------------------------------------------------------------------------------------------

export function DeletionRequestsModule({ apiBase, adminFetch, permissions, notify }: CommonProps) {
  const [requests, setRequests] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const canResolve = permissions.includes('CUSTOMERS_PII_VIEW');

  const load = useCallback(async () => {
    const res = await adminFetch(`${apiBase}/api/admin/account-deletion-requests`);
    const data = await readJson(res);
    if (!res.ok) setError(errorText(data, 'Could not load requests.'));
    else setRequests(data.requests || []);
  }, [adminFetch, apiBase]);

  useEffect(() => {
    load();
  }, [load]);

  async function resolve(id: string, status: 'COMPLETED' | 'REJECTED') {
    const message =
      status === 'COMPLETED'
        ? 'Delete this account? Name, email, phone, addresses, PAN, wishlist and saved designs are removed and login is disabled. Orders are kept for tax records. This cannot be undone.'
        : 'Reject this deletion request?';
    if (!window.confirm(message)) return;
    const note = window.prompt('Note for the record (optional):', '') ?? '';
    const res = await adminFetch(`${apiBase}/api/admin/account-deletion-requests/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, note: note.trim() || undefined, confirm: true }),
    });
    const data = await readJson(res);
    if (!res.ok) return notify(errorText(data, 'Could not resolve the request.'));
    notify(status === 'COMPLETED' ? 'Account deleted.' : 'Request rejected.');
    load();
  }

  return (
    <div className="mrs-card" data-testid="deletion-requests-module">
      <div className="mrs-card-header">
        <h2 className="mrs-card-title">Account deletion requests</h2>
      </div>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead><tr><th>Requested</th><th>Email</th><th>Reason</th><th>Status</th><th>Resolved</th><th /></tr></thead>
          <tbody>
            {requests.length === 0 ? (
              <tr><td colSpan={6} style={{ color: 'var(--mrs-muted)' }}>No requests.</td></tr>
            ) : (
              requests.map((r) => (
                <tr key={r.id}>
                  <td>{when(r.requestedAt)}</td>
                  <td>{r.email}</td>
                  <td>{r.reason || '—'}</td>
                  <td>{r.status}</td>
                  <td>{r.resolvedAt ? `${when(r.resolvedAt)} by ${r.resolvedBy}` : '—'}</td>
                  <td>
                    {r.status === 'OPEN' && canResolve ? (
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="mrs-btn mrs-btn-secondary" style={{ padding: '2px 10px', fontSize: 11 }} onClick={() => resolve(r.id, 'COMPLETED')}>Delete account</button>
                        <button type="button" className="mrs-btn mrs-btn-secondary" style={{ padding: '2px 10px', fontSize: 11 }} onClick={() => resolve(r.id, 'REJECTED')}>Reject</button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Invoice (GST) settings
// ---------------------------------------------------------------------------------------------------------------

const INVOICE_FIELDS: Array<{ key: string; label: string; hint?: string; multiline?: boolean }> = [
  { key: 'legalName', label: 'Legal name (as on the GST certificate)' },
  { key: 'gstin', label: 'GSTIN', hint: '15 characters; the check digit is verified.' },
  { key: 'registeredAddress', label: 'Registered address (as on the GST certificate)', multiline: true },
  { key: 'state', label: 'State' },
  { key: 'stateCode', label: 'State code', hint: 'Must match the first two digits of the GSTIN.' },
  { key: 'hsnCode', label: 'HSN code', hint: 'Default 711319, to be confirmed with the CA.' },
  { key: 'numberFormat', label: 'Invoice number format', hint: '{FY} = financial year (resets every 1 April), {0001} = running number.' },
];

export function InvoiceSettingsModule({ apiBase, adminFetch, permissions, notify }: CommonProps) {
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [state, setState] = useState<{ printedGstin: string; missing: string[]; liveSwitchAllowed: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = permissions.includes('SETTINGS_MANAGE');

  const apply = (data: any) => {
    setForm({ ...data.settings });
    setState({ printedGstin: data.printedGstin, missing: data.missing || [], liveSwitchAllowed: Boolean(data.liveSwitchAllowed) });
  };

  useEffect(() => {
    adminFetch(`${apiBase}/api/admin/settings/invoice`).then(async (res) => {
      const data = await readJson(res);
      if (!res.ok) setError(errorText(data, 'Could not load invoice settings.'));
      else apply(data);
    });
  }, [adminFetch, apiBase]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    try {
      const res = await adminFetch(`${apiBase}/api/admin/settings/invoice`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(errorText(data, 'Could not save.'));
      apply(data);
      notify('Invoice settings saved.');
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mrs-card" data-testid="invoice-settings-module">
      <div className="mrs-card-header">
        <div>
          <h2 className="mrs-card-title">Invoice & GST details</h2>
          <p style={{ fontSize: 13, color: 'var(--mrs-muted)', marginTop: 4 }}>
            Printed on every tax invoice. Until GSTIN, legal name, address and state are filled in, invoices show
            &quot;GSTIN: pending&quot; and the live payment switch stays blocked.
          </p>
        </div>
      </div>
      {state ? (
        <div
          role="status"
          data-testid="invoice-settings-status"
          style={{
            padding: 12,
            borderRadius: 8,
            marginBottom: 12,
            border: '1px solid var(--mrs-border)',
            background: state.liveSwitchAllowed ? 'rgba(46,125,50,0.08)' : 'rgba(198,40,40,0.06)',
          }}
        >
          Invoices currently print <strong>GSTIN: {state.printedGstin}</strong>.{' '}
          {state.liveSwitchAllowed ? 'Details complete: the live switch is no longer blocked by invoice settings.' : `Missing: ${state.missing.join(', ')}. Live switch blocked.`}
        </div>
      ) : null}
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      {form ? (
        <form onSubmit={save} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
          {INVOICE_FIELDS.map((f) => (
            <div className="mrs-form-row" key={f.key} style={f.multiline ? { gridColumn: '1 / -1' } : undefined}>
              <label className="mrs-label" htmlFor={`inv-${f.key}`}>{f.label}</label>
              {f.multiline ? (
                <textarea id={`inv-${f.key}`} className="mrs-input" rows={3} value={form[f.key] ?? ''} readOnly={!canEdit} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
              ) : (
                <input id={`inv-${f.key}`} className="mrs-input" value={form[f.key] ?? ''} readOnly={!canEdit} onChange={(e) => setForm({ ...form, [f.key]: f.key === 'gstin' ? e.target.value.toUpperCase() : e.target.value })} />
              )}
              {f.hint ? <div style={{ fontSize: 11.5, color: 'var(--mrs-muted)', marginTop: 2 }}>{f.hint}</div> : null}
            </div>
          ))}
          {canEdit ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <button className="mrs-btn mrs-btn-gold" type="submit" disabled={busy}>Save invoice settings</button>
            </div>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Product page settings: dispatch line, exchange / buyback %, standard studio rates and the two display toggles.
// None of these values change a price.
// ---------------------------------------------------------------------------------------------------------------

interface ProductPageForm {
  dispatchTimeText: string;
  exchangePercent: string;
  buybackPercent: string;
  showExchangeValue: boolean;
  standardMakingChargePerGramInr: string;
  standardDiamondRatePerCaratInr: string;
  showStandardRateComparison: boolean;
  show3dViewer: boolean;
}

const toForm = (s: any): ProductPageForm => ({
  dispatchTimeText: String(s?.dispatchTimeText ?? ''),
  exchangePercent: String(s?.exchangePercent ?? ''),
  buybackPercent: String(s?.buybackPercent ?? ''),
  showExchangeValue: Boolean(s?.showExchangeValue),
  standardMakingChargePerGramInr: String(s?.standardMakingChargePerGramInr ?? ''),
  standardDiamondRatePerCaratInr: String(s?.standardDiamondRatePerCaratInr ?? ''),
  showStandardRateComparison: Boolean(s?.showStandardRateComparison),
  show3dViewer: Boolean(s?.show3dViewer),
});

export function ProductPageSettingsModule({ apiBase, adminFetch, permissions, notify }: CommonProps) {
  const [form, setForm] = useState<ProductPageForm | null>(null);
  const [meta, setMeta] = useState<{ updatedBy: string | null; updatedAt: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = permissions.includes('SETTINGS_MANAGE');

  const apply = (data: any) => {
    setForm(toForm(data.settings));
    setMeta({ updatedBy: data.settings?.updatedBy ?? null, updatedAt: data.settings?.updatedAt ?? null });
  };

  useEffect(() => {
    adminFetch(`${apiBase}/api/admin/settings/product-page`).then(async (res) => {
      const data = await readJson(res);
      if (!res.ok) setError(errorText(data, 'Could not load product page settings.'));
      else apply(data);
    });
  }, [adminFetch, apiBase]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setBusy(true);
    try {
      const body = {
        dispatchTimeText: form.dispatchTimeText.trim(),
        exchangePercent: Number(form.exchangePercent),
        buybackPercent: Number(form.buybackPercent),
        showExchangeValue: form.showExchangeValue,
        standardMakingChargePerGramInr: Number(form.standardMakingChargePerGramInr),
        standardDiamondRatePerCaratInr: Number(form.standardDiamondRatePerCaratInr),
        showStandardRateComparison: form.showStandardRateComparison,
        show3dViewer: form.show3dViewer,
      };
      const res = await adminFetch(`${apiBase}/api/admin/settings/product-page`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await readJson(res);
      if (!res.ok) {
        const fields = data?.details?.fieldErrors;
        throw new Error(
          fields && typeof fields === 'object'
            ? Object.entries(fields).map(([k, v]) => `${k}: ${(v as string[]).join(', ')}`).join('; ')
            : errorText(data, 'Could not save.')
        );
      }
      apply(data);
      notify('Product page settings saved. The storefront picks them up within a minute.');
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const text = (key: keyof ProductPageForm, label: string, hint: string, inputMode?: 'numeric' | 'decimal') =>
    form ? (
      <div className="mrs-form-row">
        <label className="mrs-label" htmlFor={`ppg-${key}`}>{label}</label>
        <input
          id={`ppg-${key}`}
          className="mrs-input"
          inputMode={inputMode}
          value={form[key] as string}
          readOnly={!canEdit}
          onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        />
        <div style={{ fontSize: 11.5, color: 'var(--mrs-muted)', marginTop: 2 }}>{hint}</div>
      </div>
    ) : null;

  const toggle = (key: 'showExchangeValue' | 'showStandardRateComparison' | 'show3dViewer', label: string, hint: string) =>
    form ? (
      <div className="mrs-form-row" style={{ gridColumn: '1 / -1' }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600 }}>
          <input
            type="checkbox"
            data-testid={`ppg-${key}`}
            checked={form[key]}
            disabled={!canEdit}
            onChange={(e) => setForm({ ...form, [key]: e.target.checked })}
          />
          {label}: {form[key] ? 'ON' : 'OFF'}
        </label>
        <div style={{ fontSize: 11.5, color: 'var(--mrs-muted)', marginTop: 2 }}>{hint}</div>
      </div>
    ) : null;

  return (
    <div className="mrs-card" data-testid="product-page-settings-module">
      <div className="mrs-card-header">
        <div>
          <h2 className="mrs-card-title">Product page settings</h2>
          <p style={{ fontSize: 13, color: 'var(--mrs-muted)', marginTop: 4 }}>
            What every priced product page says about dispatch, exchange / buyback and the standard studio rates.
            Prices and checkout amounts are not affected. Stock per piece is set under Inventory Management.
          </p>
          {meta?.updatedAt ? (
            <p style={{ fontSize: 12, color: 'var(--mrs-muted)', marginTop: 4 }}>
              Last saved {when(meta.updatedAt)} by {meta.updatedBy}
            </p>
          ) : (
            <p style={{ fontSize: 12, color: 'var(--mrs-muted)', marginTop: 4 }}>Showing defaults (never saved).</p>
          )}
        </div>
      </div>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      {form ? (
        <form onSubmit={save} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
          {text('dispatchTimeText', 'Dispatch time', 'e.g. "Ships in 2–4 business days". Leave blank to show no dispatch line.')}
          {text('exchangePercent', 'Lifetime exchange (%)', 'Of the piece\'s current gold + diamond value.', 'decimal')}
          {text('buybackPercent', 'Buyback (%)', 'Of the piece\'s current gold + diamond value.', 'decimal')}
          {text('standardMakingChargePerGramInr', 'Standard making charge (₹/g)', 'Shown struck through next to the actual making rate.', 'numeric')}
          {text('standardDiamondRatePerCaratInr', 'Standard diamond rate (₹/ct)', 'Shown struck through next to the actual diamond rate.', 'numeric')}
          {toggle(
            'showStandardRateComparison',
            'Show standard-rate comparison',
            'ON: struck standard rates and "You save ₹X". OFF: a "Special online making charge" badge instead.'
          )}
          {toggle(
            'showExchangeValue',
            'Show today\'s exchange / buyback value in the price breakup',
            'Keep OFF until the client confirms the basis: gold at today\'s rate × gold weight + diamonds at today\'s rate; no making, GST or coloured stones.'
          )}
          {toggle(
            'show3dViewer',
            'Show "View in 3D" on product pages',
            'Only for pieces with an approved 3D model. Also needs the storefront 3D flag; until then this switch has no effect.'
          )}
          {canEdit ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <button className="mrs-btn mrs-btn-gold" type="submit" disabled={busy}>Save product page settings</button>
            </div>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}

/** Inventory table cell: shows the stock count and, with PRODUCTS_WRITE, lets the admin set it (audited). */
export function StockQuantityCell({
  apiBase,
  adminFetch,
  permissions,
  notify,
  sku,
  quantity,
  onSaved,
}: CommonProps & { sku: string; quantity: number; onSaved: (qty: number) => void }) {
  const [value, setValue] = useState(String(quantity ?? 0));
  const [busy, setBusy] = useState(false);
  useEffect(() => setValue(String(quantity ?? 0)), [quantity]);
  const canEdit = permissions.includes('PRODUCTS_WRITE');
  if (!canEdit) return <strong>{quantity} units</strong>;
  const dirty = value !== String(quantity ?? 0);

  async function save() {
    const next = Number(value);
    if (!Number.isInteger(next) || next < 0) {
      notify('Stock must be a whole number, 0 or more.');
      return;
    }
    setBusy(true);
    try {
      const res = await adminFetch(`${apiBase}/api/admin/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sku, setQuantity: next, expectedQuantity: quantity, reason: 'Stock set in admin inventory table' }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(errorText(data, 'Could not save stock.'));
      onSaved(Number(data.inventoryQuantity));
      notify(`${sku}: stock ${data.previousQuantity} → ${data.inventoryQuantity}`);
    } catch (err: any) {
      notify(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <input
        aria-label={`Stock for ${sku}`}
        className="mrs-input"
        style={{ width: 72, padding: '4px 8px' }}
        inputMode="numeric"
        value={value}
        onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, ''))}
      />
      {dirty ? (
        <button type="button" className="mrs-btn mrs-btn-gold" style={{ padding: '4px 10px' }} disabled={busy} onClick={save}>
          Save
        </button>
      ) : (
        <span style={{ fontSize: 12, color: 'var(--mrs-muted)' }}>{quantity > 0 ? 'in stock' : 'sold / none'}</span>
      )}
    </span>
  );
}

/** One order line's price breakup as charged at checkout (snapshot saved with the order). */
function LineBreakup({ b }: { b: Record<string, any> }) {
  const rows: [string, string, string][] = [
    [`Gold ${b.metalPurity ?? ''}`, `${b.goldWeightGrams ?? '—'} g × ${inr(b.metalRatePerGramInr)}/g`, inr(b.goldValueInr)],
    ['Making', `${b.goldWeightGrams ?? '—'} g × ${inr(b.makingChargeRateInr)}/g`, inr(b.makingChargeValueInr)],
  ];
  if (Number(b.diamondCarats) > 0) rows.push(['Diamonds', `${Number(b.diamondCarats)} ct × ${inr(b.diamondRatePerCaratInr)}/ct`, inr(b.diamondValueInr)]);
  rows.push([`GST ${Number(b.gstRatePercent)}%`, '', inr(b.gstAmountInr)]);
  return (
    <table style={{ fontSize: 11.5, marginTop: 6 }}>
      <tbody>
        {rows.map(([label, basis, amount]) => (
          <tr key={label}><td style={{ paddingRight: 10 }}>{label}</td><td style={{ paddingRight: 10, color: 'var(--mrs-muted)' }}>{basis}</td><td style={{ textAlign: 'right' }}>{amount}</td></tr>
        ))}
        <tr><td><strong>Total</strong></td><td style={{ color: 'var(--mrs-muted)' }}>rates of {when(b.calculatedAt)}</td><td style={{ textAlign: 'right' }}><strong>{inr(b.totalInr)}</strong></td></tr>
        {b.matchesChargedPrice === false ? (
          <tr><td colSpan={3} style={{ color: 'var(--mrs-danger)' }}>Charged {inr(b.chargedUnitPriceInr)} per piece, which differs from this breakup total.</td></tr>
        ) : null}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Refunds: every refund recorded against an order.
// ---------------------------------------------------------------------------------------------------------------

export function RefundsModule({ apiBase, adminFetch }: Omit<CommonProps, 'notify'>) {
  const [refunds, setRefunds] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    adminFetch(`${apiBase}/api/admin/refunds`).then(async (res) => {
      const data = await readJson(res);
      if (!res.ok) setError(errorText(data, 'Could not load refunds.'));
      else setRefunds(data.refunds || []);
    });
  }, [adminFetch, apiBase]);
  return (
    <div className="mrs-card" data-testid="refunds-module">
      <div className="mrs-card-header">
        <h2 className="mrs-card-title">Refunds</h2>
      </div>
      {error ? <p role="alert" style={{ color: 'var(--mrs-danger)' }}>{error}</p> : null}
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead>
            <tr><th>Processed</th><th>Order #</th><th>Amount</th><th>Status</th><th>Razorpay refund ID</th><th>Payment ID</th><th>Reason</th><th>By</th></tr>
          </thead>
          <tbody>
            {!refunds ? (
              <tr><td colSpan={8}>Loading…</td></tr>
            ) : refunds.length === 0 ? (
              <tr><td colSpan={8} style={{ color: 'var(--mrs-muted)' }}>No refunds yet.</td></tr>
            ) : (
              refunds.map((r) => (
                <tr key={r.id}>
                  <td>{when(r.processedAt)}</td>
                  <td>{r.orderNumber}</td>
                  <td><strong>{inr(r.amountInr)}</strong></td>
                  <td>{r.status}</td>
                  <td><code>{r.providerRefundId}</code></td>
                  <td><code>{r.paymentId}</code></td>
                  <td>{r.reason || '—'}</td>
                  <td>{r.initiatedByEmail}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// AI Stylist usage: daily chat / image counts, estimated spend and the monthly budget guard.
// ---------------------------------------------------------------------------------------------------------------
interface StylistDay {
  day: string;
  chats: number;
  images: number;
  imageCacheHits: number;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  flows?: Partial<Record<'designer' | 'inspiration' | 'tryon' | 'outfit', { images: number; costInr: number }>>;
}
const FLOW_LABELS: [keyof NonNullable<StylistDay['flows']>, string][] = [
  ['designer', 'Designer'],
  ['inspiration', 'Inspiration'],
  ['tryon', 'Try-on'],
  ['outfit', 'Outfit (on a model)'],
];
interface StylistUsageView {
  today: StylistDay;
  month: { month: string; costInr: number; images: number; chats: number; budgetInr: number; imagesOff: boolean; imagesOffSince?: string };
  caps: { chatPerDay: number; imagePerDay: number; imagePerVisitorPerDay: number };
  prices: { usdInr: number; chatInputUsdPerM: number; chatOutputUsdPerM: number; imageInr: number; designImageInr?: number };
  days: StylistDay[];
}

export function StylistUsageModule({ apiBase, adminFetch }: Omit<CommonProps, 'notify' | 'permissions'>) {
  const [data, setData] = useState<StylistUsageView | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    adminFetch(`${apiBase}/api/admin/stylist/usage`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const j = (await res.json()) as StylistUsageView;
        if (alive) setData(j);
      })
      .catch(() => alive && setError('Could not load AI Stylist usage.'));
    return () => {
      alive = false;
    };
  }, [apiBase, adminFetch]);
  const inr = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
  if (error) return <div className="mrs-card"><p role="alert">{error}</p></div>;
  if (!data) return <div className="mrs-card"><p>Loading…</p></div>;
  const pct = Math.min(100, Math.round((data.month.costInr / data.month.budgetInr) * 100));
  return (
    <div className="mrs-card" data-testid="stylist-usage-module">
      <div className="mrs-card-header">
        <div>
          <h2 className="mrs-card-title">AI Stylist usage &amp; spend</h2>
          <p style={{ fontSize: 13, color: 'var(--mrs-muted)', marginTop: 4 }}>
            Estimated from token counts and image counts x the prices below (Google's console is the real bill). When the month reaches the budget, style-preview images switch off automatically and customers see the “resting” message; chat carries on.
          </p>
        </div>
      </div>
      <p style={{ margin: '12px 0' }}>
        <strong>{data.month.month}</strong>: estimated spend <strong>{inr(data.month.costInr)}</strong> of {inr(data.month.budgetInr)} budget ({pct}%) · {data.month.chats} chats · {data.month.images} images ·{' '}
        <span className={data.month.imagesOff ? 'mrs-badge-warning' : 'mrs-badge-success'}>{data.month.imagesOff ? 'Images OFF (budget reached)' : 'Images ON'}</span>
      </p>
      <p style={{ fontSize: 13 }}>
        Today: {data.today.chats}/{data.caps.chatPerDay} chats · {data.today.images}/{data.caps.imagePerDay} images (max {data.caps.imagePerVisitorPerDay} per visitor) · {data.today.imageCacheHits} repeat previews served free · est. {inr(data.today.costInr)}
      </p>
      <div className="mrs-table-wrap" data-testid="stylist-usage-flows">
        <table className="mrs-table">
          <thead>
            <tr><th>Today by feature</th><th>Images</th><th>Est. cost</th></tr>
          </thead>
          <tbody>
            {FLOW_LABELS.map(([k, label]) => (
              <tr key={k}>
                <td>{label}</td><td>{data.today.flows?.[k]?.images ?? 0}</td><td>{inr(data.today.flows?.[k]?.costInr ?? 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mrs-table-wrap">
        <table className="mrs-table">
          <thead>
            <tr><th>Day (UTC)</th><th>Chats</th><th>Images</th><th>Repeat (free)</th><th>Input tokens</th><th>Output tokens</th><th>Est. cost</th></tr>
          </thead>
          <tbody>
            {data.days.map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td><td>{d.chats}</td><td>{d.images}</td><td>{d.imageCacheHits}</td><td>{d.inputTokens.toLocaleString('en-IN')}</td><td>{d.outputTokens.toLocaleString('en-IN')}</td><td>{inr(d.costInr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ fontSize: 12, color: 'var(--mrs-muted)', marginTop: 8 }}>
        Prices used: outfit image {inr(data.prices.imageInr)} each; designer / inspiration / try-on image {inr(data.prices.designImageInr ?? 0)} each; chat ${data.prices.chatInputUsdPerM}/M input and ${data.prices.chatOutputUsdPerM}/M output tokens; $1 = {inr(data.prices.usdInr)}.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Custom design requests from "Design with AI" (concept image, description, options, contact). Concept images are
// private: loaded with the admin token, never from a public folder.
// ---------------------------------------------------------------------------------------------------------------
interface DesignRequestView {
  id: string;
  reference: string;
  name: string;
  phone: string;
  sizeOrLength: string | null;
  budgetText: string | null;
  notes: string | null;
  pieceType: string | null;
  source: string;
  description: string;
  options: { words?: string[] } & Record<string, unknown>;
  estimate: { lowInr: number; highInr: number; label: string } | null;
  status: string;
  createdAt: string;
}
const DESIGN_STATUSES = ['NEW', 'CONTACTED', 'QUOTED', 'CLOSED'] as const;

function DesignRequestImage({ apiBase, adminFetch, id }: { apiBase: string; adminFetch: AdminFetch; id: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = '';
    let alive = true;
    adminFetch(`${apiBase}/api/admin/design-requests/${id}/image`)
      .then(async (res) => {
        if (!res.ok) return;
        url = URL.createObjectURL(await res.blob());
        if (alive) setSrc(url);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [apiBase, adminFetch, id]);
  return src ? (
    <a href={src} target="_blank" rel="noopener noreferrer">
      <img src={src} alt="Concept" style={{ width: 140, height: 140, objectFit: 'cover', borderRadius: 8, background: '#f3ebdd' }} />
    </a>
  ) : (
    <div style={{ width: 140, height: 140, borderRadius: 8, background: '#f3ebdd' }} />
  );
}

export function DesignRequestsModule({ apiBase, adminFetch, permissions, notify }: CommonProps) {
  const [rows, setRows] = useState<DesignRequestView[] | null>(null);
  const [error, setError] = useState('');
  const canManage = permissions.includes('ORDERS_MANAGE');
  const load = useCallback(() => {
    adminFetch(`${apiBase}/api/admin/design-requests`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        setRows(((await res.json()) as { requests: DesignRequestView[] }).requests);
      })
      .catch(() => setError('Could not load custom design requests.'));
  }, [apiBase, adminFetch]);
  useEffect(load, [load]);
  const setStatus = async (id: string, status: string) => {
    const res = await adminFetch(`${apiBase}/api/admin/design-requests/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      notify(`Status set to ${status}`);
      load();
    } else notify('Could not update the status.');
  };
  const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
  if (error) return <div className="mrs-card"><p role="alert">{error}</p></div>;
  if (!rows) return <div className="mrs-card"><p>Loading…</p></div>;
  return (
    <div className="mrs-card" data-testid="design-requests-module">
      <div className="mrs-card-header">
        <div>
          <h2 className="mrs-card-title">Custom design requests</h2>
          <p style={{ fontSize: 13, color: 'var(--mrs-muted)', marginTop: 4 }}>
            From “Design with AI” → Request this design. The picture is an AI concept (not a customer photo). Any estimate shown to the customer was a rough band from the rate card; confirm design, weight and price with them.
          </p>
        </div>
      </div>
      {rows.length === 0 ? (
        <p>No requests yet.</p>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {rows.map((r) => (
            <div key={r.id} style={{ display: 'flex', gap: 16, padding: 12, border: '1px solid var(--mrs-border)', borderRadius: 10, flexWrap: 'wrap' }} data-testid="design-request-row">
              <DesignRequestImage apiBase={apiBase} adminFetch={adminFetch} id={r.id} />
              <div style={{ flex: 1, minWidth: 240, fontSize: 13, lineHeight: 1.5 }}>
                <p style={{ margin: 0 }}>
                  <strong>{r.reference}</strong> · {new Date(r.createdAt).toLocaleString('en-IN')} · <span className="mrs-badge-warning">{r.status}</span> · {r.source}
                </p>
                <p style={{ margin: '4px 0' }}>
                  <strong>{r.name}</strong> · <a href={`tel:${r.phone}`}>{r.phone}</a> ·{' '}
                  <a href={`https://wa.me/${r.phone.replace(/\D/g, '')}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                </p>
                <p style={{ margin: '4px 0', whiteSpace: 'pre-line' }}>{r.description}</p>
                {r.options.words && r.options.words.length > 0 && <p style={{ margin: '4px 0', color: 'var(--mrs-muted)' }}>{r.options.words.join(' · ')}</p>}
                <p style={{ margin: '4px 0' }}>
                  {r.sizeOrLength && <>Size/length: {r.sizeOrLength} · </>}
                  {r.budgetText && <>Budget: {r.budgetText} · </>}
                  {r.estimate ? <>Shown estimate: {inr(r.estimate.lowInr)} – {inr(r.estimate.highInr)}</> : 'No estimate shown'}
                </p>
                {r.notes && <p style={{ margin: '4px 0' }}>Notes: {r.notes}</p>}
                {canManage && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                    {DESIGN_STATUSES.filter((s) => s !== r.status).map((s) => (
                      <button key={s} type="button" className="mrs-btn mrs-btn-secondary" onClick={() => void setStatus(r.id, s)}>
                        Mark {s.toLowerCase()}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
