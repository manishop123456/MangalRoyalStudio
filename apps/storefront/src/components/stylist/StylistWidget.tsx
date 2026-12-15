'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { API_BASE_URL, API_ORIGIN } from '../../lib/storefront-data';
import { resolveProductImageUrl } from '@mrs/shared';
import { SafeImage } from '../SafeImage';
import { webpVariantUrl } from '../../lib/product-image-sources';

interface StylistProduct {
  sku: string;
  handle: string;
  title: string;
  category: string;
  priceInr: number | null;
  availability: string;
  imageUrl: string;
}

interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  products?: StylistProduct[];
  /** Generated outfit-match image (data URL) with its mandatory label. */
  image?: { src: string; label: string };
  /** Uploaded outfit thumbnail shown in the customer's own bubble. */
  upload?: string;
  resting?: boolean;
}

const RESTING_TEXT = 'Our AI Stylist is resting — try again in a bit, or browse the collection.';

/** Starter prompts. `outfit` opens the photo picker instead of sending text. */
const CHIPS: { label: string; text?: string; outfit?: boolean }[] = [
  { label: '🎁 Gift for my wife', text: 'I want a gift for my wife. Can you suggest something?' },
  { label: '💍 Engagement ring ideas', text: 'Show me engagement ring ideas.' },
  { label: '✨ Everyday diamond earrings', text: 'I want diamond earrings I can wear every day.' },
  { label: '💰 Best under ₹30,000', text: 'What are your best pieces under ₹30,000?' },
  { label: '👗 Match my outfit', outfit: true },
  { label: '🔥 What’s trending?', text: 'What is trending right now?' },
  { label: '♻️ Buyback & exchange', text: 'How do your buyback and lifetime exchange work?' },
  { label: '🧾 GST & dispatch', text: 'Is GST included in the price, and how long does dispatch take?' },
  { label: '💒 Wedding jewellery', text: 'Show me wedding jewellery across different budgets: a few lower, mid-range and higher-priced pieces.' },
  { label: '🥂 Anniversary gift', text: 'I need an anniversary gift. What would you suggest?' },
  { label: '🌗 Indo-western style', text: 'Suggest pieces with an Indo-western style from your collection.' },
  { label: '🕶️ Western style', text: 'Suggest pieces with a western style from your collection.' },
  { label: '🪔 Indian ethnic style', text: 'Suggest pieces with an Indian ethnic style from your collection.' },
  { label: '🧮 Quick estimate', text: 'Quick estimate' },
];

const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Photo -> JPEG no larger than 1024 px (keeps uploads small and removes camera metadata). */
async function downscale(file: File): Promise<{ mimeType: 'image/jpeg'; data: string; preview: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('unreadable image'));
      i.src = url;
    });
    const scale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { mimeType: 'image/jpeg', data: dataUrl.split(',')[1]!, preview: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function StylistWidget() {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const pathname = usePathname();
  const idRef = useRef(1);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${API_BASE_URL}/stylist/status`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((j) => alive && setEnabled(j?.enabled === true))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    inputRef.current?.focus();
    // Full-screen chat: stop the page behind it from scrolling.
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  const push = useCallback((m: Omit<ChatMessage, 'id'>) => setMessages((prev) => [...prev, { ...m, id: idRef.current++ }]), []);

  /** Pieces 'Quick estimate' applies to: the product page being viewed, else the cards in the latest answer. */
  const focusHandles = useCallback((): string[] => {
    const m = /^\/products\/([^/?#]+)/.exec(pathname || '');
    if (m) return [decodeURIComponent(m[1]!)];
    const last = [...messages].reverse().find((x) => x.role === 'assistant' && x.products && x.products.length > 0);
    return (last?.products ?? []).slice(0, 3).map((p) => p.handle);
  }, [pathname, messages]);

  const send = useCallback(
    async (text: string) => {
      const t = text.trim();
      if (!t || busy) return;
      const history = [...messages.filter((m) => !m.resting), { id: -1, role: 'user' as const, text: t }]
        .slice(-10)
        .map((m) => ({ role: m.role, text: m.text.slice(0, 600) }));
      push({ role: 'user', text: t });
      setInput('');
      setBusy(true);
      try {
        const res = await fetch(`${API_BASE_URL}/stylist/chat`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ messages: history, ...(/quick\s+estimate/i.test(t) ? { focus: { handles: focusHandles() } } : {}) }),
        });
        if (res.status === 429) throw new Error('rate');
        const j = await res.json();
        push({ role: 'assistant', text: String(j.reply ?? RESTING_TEXT), products: j.products ?? [], resting: j.resting === true });
      } catch {
        push({ role: 'assistant', text: RESTING_TEXT, resting: true });
      } finally {
        setBusy(false);
      }
    },
    [busy, messages, push, focusHandles]
  );

  const onPhoto = useCallback(
    async (file: File | undefined) => {
      if (!file || busy) return;
      if (!/^image\/(jpeg|png|webp)$/.test(file.type) && !/\.(jpe?g|png|webp)$/i.test(file.name)) {
        push({ role: 'assistant', text: 'Please choose a JPEG, PNG or WebP photo of your outfit.' });
        return;
      }
      setBusy(true);
      try {
        const img = await downscale(file);
        push({ role: 'user', text: 'Match this outfit', upload: img.preview });
        const res = await fetch(`${API_BASE_URL}/stylist/outfit`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ image: { mimeType: img.mimeType, data: img.data }, note: input.trim() || undefined }),
        });
        if (res.status === 429) throw new Error('rate');
        const j = await res.json();
        push({
          role: 'assistant',
          text: String(j.reply ?? RESTING_TEXT),
          products: j.products ?? [],
          resting: j.resting === true,
          image: j.image && j.aiGenerated ? { src: `data:${j.image.mimeType};base64,${j.image.data}`, label: String(j.label ?? '') } : undefined,
        });
        setInput('');
      } catch {
        push({ role: 'assistant', text: RESTING_TEXT, resting: true });
      } finally {
        setBusy(false);
        if (fileRef.current) fileRef.current.value = '';
      }
    },
    [busy, input, push]
  );

  if (!enabled) return null;

  return (
    <>
      {!open && (
        <button type="button" className="mrs-stylist-fab" onClick={() => setOpen(true)} aria-haspopup="dialog" data-testid="stylist-open">
          <span aria-hidden="true">✨</span> Ask our AI Stylist
        </button>
      )}
      {open && (
        <div className="mrs-stylist-overlay" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
        <section className="mrs-stylist" role="dialog" aria-modal="true" aria-label="AI Stylist chat" data-testid="stylist-panel">
          <header className="mrs-stylist__head">
            <button type="button" className="mrs-stylist__back" onClick={() => setOpen(false)} aria-label="Back to the shop">
              <span aria-hidden="true">←</span> <span className="mrs-stylist__back-text">Back to shop</span>
            </button>
            <div className="mrs-stylist__headtext">
              <p className="mrs-stylist__title">✨ AI Stylist</p>
              <p className="mrs-stylist__sub">Mangal Royal Studio · suggestions only, prices and policies from our real catalogue</p>
            </div>
            <button type="button" className="mrs-stylist__close" onClick={() => setOpen(false)} aria-label="Close AI Stylist">
              ×
            </button>
          </header>

          <div className="mrs-stylist__list" ref={listRef} aria-live="polite">
            {messages.length === 0 && (
              <div className="mrs-stylist__intro">
                <h2 className="mrs-stylist__hello">How can I style you today?</h2>
                <p>I can help you choose jewellery for an occasion, a budget or someone special, answer questions about buyback, exchange and GST, or match a piece to your outfit.</p>
                <p className="mrs-stylist__note">I only recommend pieces that are actually in our collection.</p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`mrs-stylist__msg mrs-stylist__msg--${m.role}`}>
                {m.upload && <img className="mrs-stylist__upload" src={m.upload} alt="Your outfit photo" />}
                <p>{m.text}</p>
                {m.image && (
                  <figure className="mrs-stylist__gen">
                    <img src={m.image.src} alt="AI-generated style suggestion" />
                    <figcaption data-testid="stylist-ai-label">
                      <strong>AI-generated style suggestion.</strong> {m.image.label.replace(/^AI-generated style suggestion:?\s*/i, '')}
                    </figcaption>
                  </figure>
                )}
                {m.resting && (
                  <p>
                    <Link href="/collections/all" className="mrs-stylist__link" onClick={() => setOpen(false)}>
                      Browse the collection
                    </Link>
                  </p>
                )}
                {m.products && m.products.length > 0 && (
                  <ul className="mrs-stylist__cards">
                    {m.products.map((p) => {
                      const raw = resolveProductImageUrl(p.imageUrl, API_ORIGIN) || '';
                      const src = webpVariantUrl(raw) ?? raw;
                      return (
                        <li key={p.sku}>
                          <Link href={`/products/${p.handle}`} className="mrs-stylist__card" onClick={() => setOpen(false)}>
                            <SafeImage src={src} fallbackSrc={raw} alt="" width={64} height={64} />
                            <span>
                              <span className="mrs-stylist__card-title">{p.title}</span>
                              <span className="mrs-stylist__card-meta">
                                {p.category}
                                {p.priceInr !== null ? ` · ${inr(p.priceInr)}` : ''}
                              </span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ))}
            {busy && (
              <div className="mrs-stylist__msg mrs-stylist__msg--assistant mrs-stylist__typing" aria-label="The stylist is thinking">
                <span /> <span /> <span />
              </div>
            )}
          </div>

          <div className="mrs-stylist__chips" role="group" aria-label="Quick prompts">
            {CHIPS.map((c) => (
              <button
                key={c.label}
                type="button"
                className="mrs-stylist__chip"
                disabled={busy}
                onClick={() => (c.outfit ? fileRef.current?.click() : send(c.text!))}
              >
                {c.label}
              </button>
            ))}
          </div>

          <form
            className="mrs-stylist__form"
            onSubmit={(e) => {
              e.preventDefault();
              void send(input);
            }}
          >
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => void onPhoto(e.target.files?.[0])} data-testid="stylist-file" />
            <button type="button" className="mrs-stylist__attach" onClick={() => fileRef.current?.click()} disabled={busy} aria-label="Upload a photo of your outfit" title="Match my outfit">
              📷
            </button>
            <input
              ref={inputRef}
              className="mrs-stylist__input"
              value={input}
              maxLength={600}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about gifts, budget, occasions…"
              aria-label="Message the AI Stylist"
            />
            <button type="submit" className="mrs-stylist__send" disabled={busy || !input.trim()}>
              Send
            </button>
          </form>
        </section>
        </div>
      )}
    </>
  );
}
