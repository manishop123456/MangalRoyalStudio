'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { API_BASE_URL, API_ORIGIN } from '../../lib/storefront-data';
import { resolveProductImageUrl } from '@mrs/shared';
import { SafeImage } from '../SafeImage';
import { webpVariantUrl } from '../../lib/product-image-sources';

/** "Design with AI" inside the AI Stylist: design from a description, from an inspiration photo, try it on, request it. */

export interface DesignerProduct {
  sku: string;
  handle: string;
  title: string;
  category: string;
  priceInr: number | null;
  imageUrl: string;
}

interface Spec {
  type: string | null;
  metal: string | null;
  stone: string | null;
  shape: string | null;
  style: string | null;
  budgetInr: number | null;
  summary: string;
  source: string;
  refinements: string[];
}
interface Concept {
  id: string;
  image: { mimeType: string; data: string };
  token: string;
  spec: Spec;
}
interface Estimate {
  lowInr: number;
  highInr: number;
  label: string;
}
interface Msg {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  upload?: string;
  concepts?: Concept[];
  label?: string;
  estimate?: Estimate | null;
  products?: DesignerProduct[];
  tryon?: { src: string; label: string };
}

/** The piece to try on: a catalogue piece or a concept. */
export type TryOnPiece = { kind: 'sku'; sku: string; title: string; imageSrc: string; category: string } | { kind: 'concept'; concept: Concept; title: string };

export const CONCEPT_LABEL = 'AI concept — custom pieces are made to order. Final design, weight and price are confirmed by our studio.';
export const TRYON_LABEL = 'AI try-on preview — actual piece may differ slightly.';
export const CONSENT_TEXT =
  "I'm 18+ and this is my photo or I have permission. My photo is sent to Google's AI to create this preview and is not stored by Mangal Royal Studio.";

const OPTIONS: { key: 'type' | 'metal' | 'stone' | 'shape' | 'style'; label: string; values: [string, string][] }[] = [
  { key: 'type', label: 'Type', values: [['ring', 'Ring'], ['earrings', 'Earrings'], ['pendant', 'Pendant'], ['necklace', 'Necklace'], ['bracelet', 'Bracelet'], ['bangle', 'Bangle'], ['nose_pin', 'Nose pin']] },
  {
    key: 'metal',
    label: 'Metal',
    values: [['14k_yellow', '14K yellow'], ['14k_rose', '14K rose'], ['14k_white', '14K white'], ['18k_yellow', '18K yellow'], ['18k_rose', '18K rose'], ['18k_white', '18K white']],
  },
  { key: 'stone', label: 'Stone', values: [['lab_diamond', 'Lab-grown diamond'], ['emerald', 'Emerald'], ['ruby', 'Ruby'], ['sapphire', 'Sapphire'], ['coloured', 'Other coloured stones'], ['none', 'No stones']] },
  { key: 'shape', label: 'Stone shape', values: [['round', 'Round'], ['oval', 'Oval'], ['pear', 'Pear'], ['emerald', 'Emerald cut'], ['cushion', 'Cushion'], ['marquise', 'Marquise'], ['heart', 'Heart']] },
  { key: 'style', label: 'Style', values: [['minimal', 'Minimal'], ['classic', 'Classic'], ['vintage', 'Vintage'], ['temple', 'Temple'], ['indo_western', 'Indo-western'], ['statement', 'Statement']] },
];
const BUDGETS: [number, string][] = [
  [30000, 'Under ₹30k'],
  [60000, 'Under ₹60k'],
  [100000, 'Under ₹1 lakh'],
  [200000, 'Under ₹2 lakh'],
];

const IDEAS = ['Rose gold ring with a pear-shaped emerald and small diamonds around it', 'Temple-style gold choker', 'Minimal heart pendant', 'Mujhe roz pehenne ke liye chhote diamond studs chahiye'];

const RESTING = 'The AI designer is resting for now — please try again later.';
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** Photo -> JPEG no larger than `max` px (smaller upload and no camera metadata). */
async function shrink(file: File, max: number): Promise<{ mimeType: 'image/jpeg'; data: string; preview: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('unreadable image'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    return { mimeType: 'image/jpeg', data: dataUrl.split(',')[1]!, preview: dataUrl };
  } finally {
    URL.revokeObjectURL(url);
  }
}

const isImage = (f: File) => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);

function sizeLabel(type: string | null): string | null {
  if (type === 'ring') return 'Ring size (if you know it)';
  if (type === 'necklace' || type === 'pendant') return 'Chain / necklace length (optional)';
  if (type === 'bangle' || type === 'bracelet') return 'Wrist / bangle size (optional)';
  return null;
}

export function DesignerPanel({ onNavigate, tryOnRequest, onTryOnHandled }: { onNavigate: () => void; tryOnRequest?: TryOnPiece | null; onTryOnHandled?: () => void }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [opts, setOpts] = useState<Record<string, string>>({});
  const [budget, setBudget] = useState<number | null>(null);
  const [showOpts, setShowOpts] = useState(false);
  const [refining, setRefining] = useState<Concept | null>(null);
  const [tryOn, setTryOn] = useState<TryOnPiece | null>(null);
  const [consent, setConsent] = useState(false);
  const [requesting, setRequesting] = useState<Concept | null>(null);
  const idRef = useRef(1);
  const listRef = useRef<HTMLDivElement>(null);
  const inspireRef = useRef<HTMLInputElement>(null);
  const tryOnFileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const push = useCallback((m: Omit<Msg, 'id'>) => setMsgs((prev) => [...prev, { ...m, id: idRef.current++ }]), []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [msgs, busy]);

  useEffect(() => {
    if (tryOnRequest) {
      setTryOn(tryOnRequest);
      setConsent(false);
      onTryOnHandled?.();
    }
  }, [tryOnRequest, onTryOnHandled]);

  const options = () => {
    const o: Record<string, unknown> = { ...opts };
    if (budget) o.budgetInr = budget;
    return Object.keys(o).length ? o : undefined;
  };

  const handleDesignReply = (j: any) => {
    push({
      role: 'assistant',
      text: String(j?.reply ?? RESTING),
      concepts: Array.isArray(j?.concepts) ? j.concepts : [],
      label: j?.label,
      estimate: j?.estimate ?? null,
      products: Array.isArray(j?.products) ? j.products : [],
    });
  };

  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${API_BASE_URL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 429) return { reply: 'You are going a little fast — please wait a minute and try again.' };
    return res.json().catch(() => ({ reply: RESTING }));
  };

  const design = async () => {
    const t = text.trim();
    if (busy || (!t && !opts.type && !refining)) return;
    setBusy(true);
    try {
      if (refining) {
        push({ role: 'user', text: `Change: ${t}` });
        setText('');
        const j = await post('/stylist/design', { refine: { concept: refining, instruction: t } });
        setRefining(null);
        handleDesignReply(j);
      } else {
        const chosen = OPTIONS.flatMap((g) => (opts[g.key] ? [g.values.find((v) => v[0] === opts[g.key])?.[1]] : [])).filter(Boolean);
        push({ role: 'user', text: [t, chosen.length ? `(${chosen.join(', ')}${budget ? ', ' + BUDGETS.find((b) => b[0] === budget)?.[1] : ''})` : ''].filter(Boolean).join(' ') });
        setText('');
        handleDesignReply(await post('/stylist/design', { text: t || undefined, options: options() }));
      }
    } catch {
      push({ role: 'assistant', text: RESTING });
    } finally {
      setBusy(false);
    }
  };

  const inspire = async (file: File | undefined) => {
    if (!file || busy) return;
    if (!isImage(file)) {
      push({ role: 'assistant', text: 'Please choose a JPEG, PNG or WebP photo of a jewellery piece you like.' });
      return;
    }
    setBusy(true);
    try {
      const img = await shrink(file, 768);
      push({ role: 'user', text: text.trim() ? `Inspired by this photo: ${text.trim()}` : 'Inspired by this photo', upload: img.preview });
      const t = text.trim();
      setText('');
      handleDesignReply(await post('/stylist/inspire', { image: { mimeType: img.mimeType, data: img.data }, text: t || undefined, options: options() }));
    } catch {
      push({ role: 'assistant', text: RESTING });
    } finally {
      setBusy(false);
      if (inspireRef.current) inspireRef.current.value = '';
    }
  };

  const runTryOn = async (file: File | undefined) => {
    const piece = tryOn;
    if (!file || !piece || busy || !consent) return;
    if (!isImage(file)) {
      push({ role: 'assistant', text: 'Please choose a JPEG, PNG or WebP photo.' });
      return;
    }
    setTryOn(null);
    setBusy(true);
    try {
      const img = await shrink(file, 1024);
      push({ role: 'user', text: `Try on: ${piece.title}`, upload: img.preview });
      const j = await post('/stylist/tryon', {
        consent: true,
        photo: { mimeType: img.mimeType, data: img.data },
        piece: piece.kind === 'sku' ? { sku: piece.sku } : { concept: piece.concept },
      });
      push({
        role: 'assistant',
        text: String(j?.reply ?? RESTING),
        tryon: j?.image ? { src: `data:${j.image.mimeType};base64,${j.image.data}`, label: String(j.label ?? TRYON_LABEL) } : undefined,
        products: Array.isArray(j?.products) ? j.products : [],
      });
    } catch {
      push({ role: 'assistant', text: RESTING });
    } finally {
      setBusy(false);
      setConsent(false);
      if (tryOnFileRef.current) tryOnFileRef.current.value = '';
    }
  };

  const cards = (products: DesignerProduct[], heading: string) => (
    <div className="mrs-designer__similar">
      <p className="mrs-designer__similar-head">{heading}</p>
      <ul className="mrs-stylist__cards">
        {products.map((p) => {
          const raw = resolveProductImageUrl(p.imageUrl, API_ORIGIN) || '';
          const src = webpVariantUrl(raw) ?? raw;
          return (
            <li key={p.sku}>
              <Link href={`/products/${p.handle}`} className="mrs-stylist__card" onClick={onNavigate}>
                <SafeImage src={src} fallbackSrc={raw} alt="" width={64} height={64} />
                <span>
                  <span className="mrs-stylist__card-title">{p.title}</span>
                  <span className="mrs-stylist__card-meta">
                    {p.category}
                    {p.priceInr !== null ? ` · ${inr(p.priceInr)}` : ''}
                  </span>
                </span>
              </Link>
              <span className="mrs-designer__card-actions">
                <button type="button" className="mrs-stylist__act" disabled={busy} onClick={() => setTryOn({ kind: 'sku', sku: p.sku, title: p.title, imageSrc: src, category: p.category })}>
                  Try it on me
                </button>
                <Link href={`/products/${p.handle}?buynow=1`} className="mrs-stylist__buy" onClick={onNavigate}>
                  Buy now
                </Link>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );

  return (
    <>
      <div className="mrs-stylist__list" ref={listRef} aria-live="polite" data-testid="designer-list">
        {msgs.length === 0 && (
          <div className="mrs-stylist__intro">
            <h2 className="mrs-stylist__hello">Design your own piece</h2>
            <p>Describe the jewellery you dream of — in English or Hinglish — or upload a photo of a piece you like for an original design in that style. Then try it on and ask our studio to make it.</p>
            <div className="mrs-designer__ideas">
              {IDEAS.map((i) => (
                <button key={i} type="button" className="mrs-stylist__chip" onClick={() => setText(i)}>
                  {i}
                </button>
              ))}
            </div>
          </div>
        )}
        {msgs.map((m) => (
          <div key={m.id} className={`mrs-stylist__msg mrs-stylist__msg--${m.role}${m.concepts?.length ? ' mrs-designer__msg--wide' : ''}`}>
            {m.upload && <img className="mrs-stylist__upload" src={m.upload} alt="Your photo" />}
            <p>{m.text}</p>
            {m.concepts && m.concepts.length > 0 && (
              <div className="mrs-designer__concepts">
                {m.concepts.map((c, i) => {
                  const src = `data:${c.image.mimeType};base64,${c.image.data}`;
                  return (
                    <figure key={c.id} className="mrs-designer__concept" data-testid="designer-concept">
                      <img src={src} alt={`AI design concept ${i + 1}`} />
                      <figcaption data-testid="designer-label">{CONCEPT_LABEL}</figcaption>
                      <div className="mrs-designer__concept-actions">
                        <button type="button" className="mrs-designer__primary" disabled={busy} onClick={() => setRequesting(c)} data-testid="designer-request">
                          Request this design
                        </button>
                        <button
                          type="button"
                          className="mrs-stylist__act"
                          disabled={busy}
                          onClick={() => {
                            setRefining(c);
                            inputRef.current?.focus();
                          }}
                        >
                          Refine
                        </button>
                        <button type="button" className="mrs-stylist__act" disabled={busy} onClick={() => setTryOn({ kind: 'concept', concept: c, title: `AI concept ${i + 1}` })}>
                          Try it on me
                        </button>
                        <a className="mrs-stylist__act" href={src} download={`design-concept-${i + 1}.webp`}>
                          Save
                        </a>
                      </div>
                    </figure>
                  );
                })}
              </div>
            )}
            {m.estimate && (
              <p className="mrs-designer__estimate" data-testid="designer-estimate">
                {m.estimate.label}: <strong>{inr(m.estimate.lowInr)} – {inr(m.estimate.highInr)}</strong> (incl. 3% GST; depends on final weight and stones)
              </p>
            )}
            {m.tryon && (
              <figure className="mrs-stylist__gen">
                <img src={m.tryon.src} alt="AI try-on preview" />
                <figcaption data-testid="tryon-label">{TRYON_LABEL}</figcaption>
                <a className="mrs-stylist__save" href={m.tryon.src} download="try-on-preview.jpg">
                  Save preview
                </a>
              </figure>
            )}
            {m.products && m.products.length > 0 && cards(m.products, m.concepts?.length ? 'Similar pieces you can buy today' : 'The piece')}
          </div>
        ))}
        {busy && (
          <div className="mrs-stylist__msg mrs-stylist__msg--assistant mrs-designer__working" aria-label="Designing">
            <span className="mrs-stylist__typing">
              <span /> <span /> <span />
            </span>{' '}
            Creating your design… this takes about 20 seconds.
          </div>
        )}
      </div>

      {showOpts && (
        <div className="mrs-designer__opts" role="group" aria-label="Design options">
          {OPTIONS.map((g) => (
            <div key={g.key} className="mrs-designer__opt-row">
              <span className="mrs-designer__opt-label">{g.label}</span>
              <div className="mrs-designer__opt-chips">
                {g.values.map(([v, l]) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={opts[g.key] === v}
                    className={`mrs-stylist__chip${opts[g.key] === v ? ' is-on' : ''}`}
                    onClick={() => setOpts((o) => (o[g.key] === v ? Object.fromEntries(Object.entries(o).filter(([k]) => k !== g.key)) : { ...o, [g.key]: v }))}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="mrs-designer__opt-row">
            <span className="mrs-designer__opt-label">Budget</span>
            <div className="mrs-designer__opt-chips">
              {BUDGETS.map(([v, l]) => (
                <button key={v} type="button" aria-pressed={budget === v} className={`mrs-stylist__chip${budget === v ? ' is-on' : ''}`} onClick={() => setBudget(budget === v ? null : v)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {refining && (
        <p className="mrs-designer__refining">
          Refining a concept — say what to change (for example “make the stone bigger”, “thinner band”, “change to yellow gold”).{' '}
          <button type="button" className="mrs-stylist__link" onClick={() => setRefining(null)}>
            Cancel
          </button>
        </p>
      )}
      <form
        className="mrs-stylist__form"
        onSubmit={(e) => {
          e.preventDefault();
          void design();
        }}
      >
        <input ref={inspireRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => void inspire(e.target.files?.[0])} data-testid="designer-inspire-file" />
        <button type="button" className="mrs-stylist__attach" onClick={() => inspireRef.current?.click()} disabled={busy || !!refining} aria-label="Upload an inspiration photo" title="Inspiration photo">
          🖼️
        </button>
        <button type="button" className={`mrs-stylist__attach mrs-designer__opts-toggle${showOpts ? ' is-on' : ''}`} onClick={() => setShowOpts((s) => !s)} aria-expanded={showOpts} title="Options" aria-label="Design options">
          ⚙︎
        </button>
        <input
          ref={inputRef}
          className="mrs-stylist__input"
          value={text}
          maxLength={refining ? 200 : 500}
          onChange={(e) => setText(e.target.value)}
          placeholder={refining ? 'What should we change?' : 'Describe your piece… (Hinglish ok)'}
          aria-label={refining ? 'Refinement' : 'Describe the piece you want'}
          data-testid="designer-input"
        />
        <button type="submit" className="mrs-stylist__send" disabled={busy || (!text.trim() && (!!refining || !opts.type))} data-testid="designer-submit">
          {refining ? 'Refine' : 'Design'}
        </button>
      </form>

      {tryOn && (
        <div className="mrs-designer__dialog" role="dialog" aria-modal="true" aria-label="Try it on me" data-testid="tryon-dialog">
          <div className="mrs-designer__dialog-box">
            <h3>Try it on me</h3>
            <div className="mrs-designer__tryon-piece">
              <img src={tryOn.kind === 'sku' ? tryOn.imageSrc : `data:${tryOn.concept.image.mimeType};base64,${tryOn.concept.image.data}`} alt="" />
              <span>{tryOn.title}</span>
            </div>
            <p>Upload a clear photo of yourself (face, neck, ear or hand visible) or of your outfit. We add only the jewellery and keep everything else exactly as it is.</p>
            <label className="mrs-designer__consent">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} data-testid="tryon-consent" />
              <span>{CONSENT_TEXT}</span>
            </label>
            <input ref={tryOnFileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => void runTryOn(e.target.files?.[0])} data-testid="tryon-file" />
            <div className="mrs-designer__dialog-actions">
              <button type="button" className="mrs-designer__primary" disabled={!consent} onClick={() => tryOnFileRef.current?.click()} data-testid="tryon-choose">
                Choose my photo
              </button>
              <button type="button" className="mrs-stylist__act" onClick={() => setTryOn(null)}>
                Cancel
              </button>
            </div>
            <p className="mrs-stylist__note">Prefer not to upload a personal photo? Use “Match my outfit” in the Stylist tab to see pieces on a model instead.</p>
          </div>
        </div>
      )}

      {requesting && <RequestDialog concept={requesting} onClose={() => setRequesting(null)} />}
    </>
  );
}

function RequestDialog({ concept, onClose }: { concept: Concept; onClose: () => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [size, setSize] = useState('');
  const [budget, setBudget] = useState('');
  const [notes, setNotes] = useState('');
  const [state, setState] = useState<'form' | 'sending' | 'done'>('form');
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ reference: string; whatsappUrl: string; estimate: Estimate | null } | null>(null);
  const sizeText = sizeLabel(concept.spec.type);

  const submit = async () => {
    setError('');
    setState('sending');
    try {
      const res = await fetch(`${API_BASE_URL}/stylist/design-request`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ concept, name, phone, sizeOrLength: size || undefined, budget: budget || undefined, notes: notes || undefined }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status !== 201) {
        setError(String(j?.message ?? (res.status === 429 ? 'Too many requests — please try again in a few minutes.' : 'Could not send your request. Please try again.')));
        setState('form');
        return;
      }
      setDone({ reference: j.reference, whatsappUrl: j.whatsappUrl, estimate: j.estimate ?? null });
      setState('done');
    } catch {
      setError('Could not send your request. Please try again.');
      setState('form');
    }
  };

  return (
    <div className="mrs-designer__dialog" role="dialog" aria-modal="true" aria-label="Request this design" data-testid="request-dialog">
      <div className="mrs-designer__dialog-box">
        <h3>Request this design</h3>
        <div className="mrs-designer__tryon-piece">
          <img src={`data:${concept.image.mimeType};base64,${concept.image.data}`} alt="" />
          <span>{concept.spec.summary}</span>
        </div>
        {state !== 'done' ? (
          <form
            className="mrs-designer__request"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label>
              Your name
              <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} autoComplete="name" data-testid="request-name" />
            </label>
            <label>
              Phone / WhatsApp
              <input value={phone} onChange={(e) => setPhone(e.target.value)} required inputMode="tel" maxLength={20} autoComplete="tel" placeholder="10-digit mobile number" data-testid="request-phone" />
            </label>
            {sizeText && (
              <label>
                {sizeText}
                <input value={size} onChange={(e) => setSize(e.target.value)} maxLength={60} data-testid="request-size" />
              </label>
            )}
            <label>
              Budget (optional)
              <input value={budget} onChange={(e) => setBudget(e.target.value)} maxLength={60} placeholder="e.g. ₹60,000" data-testid="request-budget" />
            </label>
            <label>
              Notes (optional)
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={600} rows={3} data-testid="request-notes" />
            </label>
            {error && <p className="mrs-designer__error" role="alert">{error}</p>}
            <div className="mrs-designer__dialog-actions">
              <button type="submit" className="mrs-designer__primary" disabled={state === 'sending'} data-testid="request-submit">
                {state === 'sending' ? 'Sending…' : 'Send to our studio'}
              </button>
              <button type="button" className="mrs-stylist__act" onClick={onClose}>
                Cancel
              </button>
            </div>
            <p className="mrs-stylist__note">Our studio will contact you to confirm the final design, weight and price. Your details are used only for this request.</p>
          </form>
        ) : (
          <div data-testid="request-done">
            <p>
              Thank you! Your request <strong>{done?.reference}</strong> has reached our studio. We'll contact you on WhatsApp or phone.
            </p>
            {done?.estimate && (
              <p className="mrs-designer__estimate">
                {done.estimate.label}: <strong>{inr(done.estimate.lowInr)} – {inr(done.estimate.highInr)}</strong>
              </p>
            )}
            <div className="mrs-designer__dialog-actions">
              <a className="mrs-designer__primary" href={done?.whatsappUrl} target="_blank" rel="noopener noreferrer" data-testid="request-whatsapp">
                Also send it on WhatsApp
              </a>
              <button type="button" className="mrs-stylist__act" onClick={onClose}>
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
