'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { SafeImage } from '../../../components/SafeImage';
import {
  completeTheLook,
  DEFAULT_PRODUCT_PAGE_SETTINGS,
  resolveProductImageUrl,
  type ProductPageSettings,
  type CustomizationProfileRecord,
  type JewelleryProductSpec,
  type MetalPurity,
  type ProductCustomizationAssignmentRecord,
  type ProductModelAssetRecord,
} from '@mrs/shared';
import {
  API_BASE_URL,
  API_ORIGIN,
  computeLiveProductBreakup,
  formatInr,
  PRODUCT_IMAGE_PLACEHOLDER,
  storefrontFetch,
} from '../../../lib/storefront-data';
import { CustomerFacingError, friendlyApiError } from '../../../lib/customer-messages';
import { useStorefront } from '../../../components/StorefrontShell';
import { ProductCard } from '../../../components/ProductCard';
import { CHECKOUT_ENABLED, DEMO_OPEN_CHECKOUT } from '../../../lib/commerce-mode';
import { BUSINESS_INFO } from '../../../lib/business-info';
import { enquiryHref, productWhatsappMessage, whatsappHref } from '../../../lib/site-links';
import { UNVERIFIED_SPEC_NOTE, verifiedSpecRows } from '../../../lib/product-specs';
import { categoryHandleOf } from '../../../lib/catalogue-nav';
import { productThumbnailSources } from '../../../lib/product-image-sources';
import { ringSizeLabel, stockState } from '../../../lib/stock';
import ProductCustomizer from '../../../components/ProductCustomizer';
import { PricingSpecSection } from './PricingSpecSection';
import { BisTrustBadge, BuybackTrustBadge, IgiTrustBadge } from '../../../components/CertBadge';
import { RingSizePicker } from '../../../components/RingSizePicker';
import { isStandardRingSize, parseRingSize } from '../../../lib/stock';
import { CERT_LABS_TEXT, productAssurance, type CertLab } from '../../../lib/product-assurance';
import { PriceBreakupSection } from './PriceBreakupSection';
import { ProductGallery } from './ProductGallery';
import {
  absoluteModelUrl,
  findModelEntry,
  is3dEnvEnabled,
  loadModelManifest,
  shouldShow3dButton,
  want3d,
  type ModelEntry,
} from '../../../lib/three-d';
import {
  CheckIcon,
  CopyIcon,
  DiamondLineIcon,
  PhoneIcon,
  ReturnLineIcon,
  WhatsAppIcon,
} from '../../../components/chrome/icons';

const Product3DViewer = dynamic(() => import('../../../components/Product3DViewer'), { ssr: false });
const ModelViewerDialog = dynamic(() => import('../../../components/ModelViewerDialog'), { ssr: false });

const PHONE_DISPLAY = BUSINESS_INFO.supportPhone.replace(/^(\d{5})(\d{5})$/, '$1 $2');

/**
 * `initialProduct` is resolved on the server (page.tsx), so the first HTML response already contains the real
 * product instead of a not-found placeholder. Once the client catalogue loads, its copy of the same product is
 * used (same public API data).
 */
export default function ProductDetailClient({
  initialProduct = null,
  settings = DEFAULT_PRODUCT_PAGE_SETTINGS,
}: {
  initialProduct?: JewelleryProductSpec | null;
  settings?: ProductPageSettings;
}) {
  const params = useParams<{ handle: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const designIdParam = searchParams.get('designId');
  const handle = decodeURIComponent(String(params?.handle || '')).toLowerCase();
  const { products, productsLoading, addToCart, wishlistHandles, toggleWishlist, customer, canPurchase } = useStorefront();

  const matchedProduct = useMemo(() => {
    const matches = (p: JewelleryProductSpec) => p.handle.toLowerCase() === handle || p.sku.toLowerCase() === handle;
    return products.find(matches) || (initialProduct && matches(initialProduct) ? initialProduct : null);
  }, [products, handle, initialProduct]);
  const product = matchedProduct;
  // Workbook specifications come only with the server's product detail (never with the catalogue list).
  const pricingSpec = initialProduct && product && initialProduct.sku === product.sku ? initialProduct.pricingSpec ?? null : null;

  const [selectedPurity, setSelectedPurity] = useState<MetalPurity>(product?.metalPurity || '18K');
  const [selectedColor, setSelectedColor] = useState<string>(
    (product?.metalColor || 'YELLOW_GOLD').replace('_', ' ')
  );
  // The piece's own ring size (stored size, else the workbook's); there is no size picker for a ready piece.
  const pieceRingSize = product?.ringSize || pricingSpec?.ringSize || '';
  const [selectedRingSize, setSelectedRingSize] = useState<string>(pieceRingSize);
  // Price breakup accordion (phones only; always open on wider screens).
  const [breakupOpen, setBreakupOpen] = useState(false);

  // Reset selections only when the product itself changes (not when the server copy is swapped for the
  // identical catalogue copy, which would discard a choice made before the catalogue loaded).
  const matchedSku = matchedProduct?.sku;
  useEffect(() => {
    if (!matchedProduct) return;
    setSelectedPurity(matchedProduct.metalPurity);
    setSelectedColor(matchedProduct.metalColor.replace('_', ' '));
    setSelectedRingSize(pieceRingSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchedSku]);
  const [pincode, setPincode] = useState<string>('');
  // No courier serviceability API is wired up, so the checker validates format only and never names a courier
  // or promises a timeline.
  const [pincodeMessage, setPincodeMessage] = useState<string>('Secure, tracked delivery across India.');
  const [skuCopied, setSkuCopied] = useState(false);
  const [mediaMode, setMediaMode] = useState<'GALLERY' | '3D'>('GALLERY');
  // "View in 3D": env flag AND admin toggle, then the SKU must be in the server's 3D manifest (see lib/three-d).
  const env3d = is3dEnvEnabled();
  const admin3d = settings.show3dViewer === true;
  const [modelEntry, setModelEntry] = useState<ModelEntry | null>(null);
  const [viewer3dOpen, setViewer3dOpen] = useState(false);
  const [customConfig, setCustomConfig] = useState<{
    eligible: boolean;
    profile: CustomizationProfileRecord | null;
    assignment: ProductCustomizationAssignmentRecord | null;
    modelAsset: ProductModelAssetRecord | null;
  } | null>(null);
  const [customMode, setCustomMode] = useState<boolean>(Boolean(designIdParam));
  const [prefillDesign, setPrefillDesign] = useState<{
    id: string;
    name: string;
    selections: Record<string, string>;
  } | null>(null);
  const [activeMetalSwatchHex, setActiveMetalSwatchHex] = useState<string | undefined>(undefined);
  const ctaRef = useRef<HTMLDivElement>(null);
  // Arriving from a stylist "Buy now" card: bring the Buy now button (and ring size picker) into view.
  useEffect(() => {
    if (typeof window === 'undefined' || !/[?&]buynow=1\b/.test(window.location.search)) return;
    const t = window.setTimeout(() => ctaRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 400);
    return () => window.clearTimeout(t);
  }, []);
  const [ctasScrolledAway, setCtasScrolledAway] = useState(false);
  // The bar is hidden while the price breakup is on screen, so it can never cover it.
  const [breakupInView, setBreakupInView] = useState(false);
  const showStickyBar = ctasScrolledAway && !breakupInView;

  useEffect(() => {
    if (!product?.sku) return;
    let cancelled = false;
    fetch(`${API_BASE_URL}/public/products/${encodeURIComponent(product.sku)}/customization`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setCustomConfig({
            eligible: Boolean(data.eligible),
            profile: data.profile ?? null,
            assignment: data.assignment ?? null,
            modelAsset: data.modelAsset ?? null,
          });
          if (data.eligible && data.profile) {
            setCustomMode(true);
          }
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [product?.sku]);

  useEffect(() => {
    if (!designIdParam || !customer) return;
    let cancelled = false;
    storefrontFetch(`${API_BASE_URL}/customer/designs/${encodeURIComponent(designIdParam)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.design) {
          setPrefillDesign({
            id: data.design.id,
            name: data.design.name,
            selections: data.design.selections || {},
          });
          setCustomMode(true);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [designIdParam, customer]);

  // Sticky enquiry bar: shown once the main CTAs have scrolled up out of view.
  const hasProduct = Boolean(product);
  useEffect(() => {
    const el = ctaRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => {
      setCtasScrolledAway(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasProduct]);
  const hasBreakup = Boolean(product?.priceBreakup && !product.priceOnRequest);
  useEffect(() => {
    const el = document.querySelector('[data-testid="price-breakup"]');
    if (!el || typeof IntersectionObserver === 'undefined') {
      setBreakupInView(false);
      return;
    }
    // Bottom margin = bar height plus a gap: the bar goes before the breakup can reach it.
    const io = new IntersectionObserver(([entry]) => setBreakupInView(entry.isIntersecting), {
      rootMargin: '0px 0px 96px 0px',
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasProduct, hasBreakup]);
  useEffect(() => {
    document.body.classList.toggle('has-sticky-bar', showStickyBar);
    return () => document.body.classList.remove('has-sticky-bar');
  }, [showStickyBar]);

  const productSku = product?.sku ?? null;
  useEffect(() => {
    setModelEntry(null);
    if (!want3d(env3d, admin3d) || !productSku) return;
    let alive = true;
    loadModelManifest(API_BASE_URL).then((m) => {
      if (alive) setModelEntry(findModelEntry(m, productSku));
    });
    return () => {
      alive = false;
    };
  }, [env3d, admin3d, productSku]);
  const show3dButton = shouldShow3dButton({ envEnabled: env3d, adminEnabled: admin3d, entry: modelEntry });

  const gallery = useMemo(() => {
    if (!product) return [];
    if (product.galleryImages && product.galleryImages.length > 0) {
      return product.galleryImages.map((u) => resolveProductImageUrl(u, API_ORIGIN));
    }
    const fallbackImgs = [
      resolveProductImageUrl(product.imageUrl, API_ORIGIN),
      resolveProductImageUrl(product.altImageUrl, API_ORIGIN),
    ].filter(Boolean);
    return fallbackImgs.length > 0 ? fallbackImgs : [PRODUCT_IMAGE_PLACEHOLDER];
  }, [product]);

  const supportedPurities = useMemo<MetalPurity[]>(() => {
    if (!product) return [];
    if (product.variants && product.variants.length > 0) {
      return Array.from(new Set(product.variants.map((v) => v.metalPurity)));
    }
    return [product.metalPurity];
  }, [product]);

  const supportedColors = useMemo<string[]>(() => {
    if (!product) return [];
    if (product.variants && product.variants.length > 0) {
      return Array.from(new Set(product.variants.map((v) => v.metalColor.replace('_', ' '))));
    }
    return [product.metalColor.replace('_', ' ')];
  }, [product]);

  const breakup = useMemo(
    () => (product ? computeLiveProductBreakup(product, selectedPurity) : null),
    [product, selectedPurity]
  );

  const isPriceOnRequest = Boolean(breakup?.priceOnRequest);
  // Ready stock: one physical piece. At 0: 'reserved' while an unpaid checkout holds it, 'sold' once paid;
  // null for Price-on-request pieces.
  const stock = product ? stockState(product) : null;
  // Add-to-bag / Buy-now only for buyers allowed to purchase (public checkout, or a signed-in tester while
  // checkout runs in test mode), and only on pieces with an approved price that are in stock.
  // A ring size outside the standard range is made to order: enquiry only, no online checkout.
  const pickedSize = parseRingSize(selectedRingSize);
  const sizeMadeToOrder = pickedSize !== null && !isStandardRingSize(pickedSize);
  const canBuyOnline = canPurchase && !isPriceOnRequest && stock === 'in_stock' && !sizeMadeToOrder;
  // Demo: a signed-out visitor still sees Buy now (checkout asks them to sign in first).
  const guestBuy = DEMO_OPEN_CHECKOUT && !customer && !canPurchase && !isPriceOnRequest && stock === 'in_stock' && !sizeMadeToOrder;
  // Claims only from real data: unverified pieces (price on request without workbook data, held pieces) get a
  // neutral eyebrow and no BIS / IGI; verified plain gold shows its hallmarked karat; IGI only with diamonds > 0.
  const assurance = product
    ? productAssurance({ ...product, pricingSpec }, selectedPurity)
    : { verified: false, eyebrow: '', showBis: false, certLabs: [] as CertLab[], showLabBadge: false };
  const effectivePrice =
    !product || !breakup || isPriceOnRequest
      ? 0
      : Number(breakup.finalProposedPriceInr || product.currentShopifyPriceInr);

  const isWished = product ? wishlistHandles.includes(product.handle) : false;
  // "Complete the look": 2-3 real, in-stock, priced pieces from OTHER categories that go with this one (same metal
  // colour / karat / stones and a comparable price), computed from catalogue fields only (no AI call). If fewer than
  // two such pieces exist, fall back to up to 4 other ACTIVE pieces from the same category.
  const relatedProducts = useMemo(() => {
    if (!product) return [];
    const look = completeTheLook(product, products, 3);
    if (look.length >= 2) return look;
    return products
      .filter(
        (p) =>
          p.sku !== product.sku &&
          p.category === product.category &&
          (p.status === undefined || p.status === 'ACTIVE')
      )
      .slice(0, 4);
  }, [product, products]);

  // Only reachable without a server-resolved product (e.g. the API was briefly unreachable during SSR): wait for
  // the client catalogue rather than claiming the piece does not exist.
  if (!product && productsLoading) {
    return (
      <div className="mrs-section-pad pdp-status" aria-busy="true">
        Loading this piece…
      </div>
    );
  }

  if (!matchedProduct || !product || !breakup) {
    return (
      <div className="mrs-section-pad pdp-status">
        <h1 className="mrs-h2">Creation Not Found</h1>
        <p>We could not locate a jewellery piece matching &ldquo;{handle}&rdquo;.</p>
        <Link href="/collections/all" className="mrs-btn mrs-btn--primary">
          Browse all jewellery
        </Link>
      </div>
    );
  }

  const categoryHandle = categoryHandleOf(product);
  const isRing = product.category === 'Rings' || product.category === 'Solitaires';
  // The ring's actual size ("Size 14"), shown only when the data states one. No resizing is promised.
  const ringSize = isRing ? ringSizeLabel(pieceRingSize) : null;
  const sizeEnquiryLink = whatsappHref(`Hi, I'm interested in ${product.title} (${product.sku}) in a different ring size`);
  const openBreakup = (e?: React.MouseEvent) => {
    e?.preventDefault();
    setBreakupOpen(true);
    requestAnimationFrame(() =>
      document.getElementById('price-breakup')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    );
  };
  const specRows = verifiedSpecRows(product);
  const waLink = whatsappHref(productWhatsappMessage(product.title, product.sku));
  const showCustomizer = Boolean(customMode && customConfig?.eligible && customConfig.profile);

  const copySku = async () => {
    try {
      await navigator.clipboard.writeText(product.sku);
      setSkuCopied(true);
      setTimeout(() => setSkuCopied(false), 2000);
    } catch {
      // Clipboard unavailable (e.g. insecure context): the SKU stays visible to copy by hand.
    }
  };

  const addCurrentToBag = (openDrawer = true) =>
    addToCart(product, {
      metalPurity: selectedPurity,
      metalColor: selectedColor,
      ringSize: selectedRingSize || undefined,
      unitPriceInr: effectivePrice,
      openDrawer,
    });

  const optionButton = (active: boolean) => `pdp-option ${active ? 'is-active' : ''}`;

  return (
    <div className="pdp">
      <div className="mrs-container pdp__grid">
        {/* LEFT: photographs (or the optional 3D viewer) */}
        <div className={`pdp__media${show3dButton ? ' pdp__media--has3d' : ''}`}>
          {customConfig?.modelAsset ? (
            <div className="pdp-media-toggle" role="group" aria-label="Media">
              <button type="button" className={optionButton(mediaMode === 'GALLERY')} onClick={() => setMediaMode('GALLERY')}>
                Photographs
              </button>
              <button type="button" className={optionButton(mediaMode === '3D')} onClick={() => setMediaMode('3D')}>
                Interactive 3D view
              </button>
            </div>
          ) : null}
          {mediaMode === '3D' && customConfig?.modelAsset ? (
            <Product3DViewer
              modelUrl={
                customConfig.modelAsset.assetUrl.startsWith('http')
                  ? customConfig.modelAsset.assetUrl
                  : `${API_BASE_URL.replace(/\/api(\/v1)?$/, '')}${customConfig.modelAsset.assetUrl}`
              }
              format={customConfig.modelAsset.mimeType === 'model/gltf+json' ? 'GLTF' : 'GLB'}
              posterImageUrl={customConfig.modelAsset.previewImageUrl || product.imageUrl}
              productTitle={product.title}
              metalTintHex={activeMetalSwatchHex}
              onFallbackToGallery={() => setMediaMode('GALLERY')}
            />
          ) : (
            <ProductGallery images={gallery} title={product.title} isWished={isWished} onToggleWish={() => toggleWishlist(product.handle)} />
          )}
          {show3dButton && modelEntry && !customConfig?.modelAsset ? (
            <button type="button" className="pdp-3d-btn" data-testid="view-in-3d" onClick={() => setViewer3dOpen(true)}>
              <span aria-hidden="true">◈</span> View in 3D
            </button>
          ) : null}
          {viewer3dOpen && modelEntry ? (
            <ModelViewerDialog
              glbUrl={absoluteModelUrl(modelEntry.glb, API_BASE_URL)}
              posterUrl={modelEntry.poster ? absoluteModelUrl(modelEntry.poster, API_BASE_URL) : null}
              title={product.title}
              onClose={() => setViewer3dOpen(false)}
            />
          ) : null}
        </div>

        {/* RIGHT: sticky enquiry column */}
        <div className="pdp__info">
          <nav aria-label="Breadcrumb" className="mrs-breadcrumb">
            <ol>
              <li>
                <Link href="/">Home</Link>
              </li>
              <li>
                <Link href={`/collections/${categoryHandle}`}>{product.category}</Link>
              </li>
              <li aria-current="page" className="pdp__crumb-current">
                {product.title}
              </li>
            </ol>
          </nav>

          <p className="mrs-eyebrow pdp__eyebrow" data-testid="pdp-eyebrow">{assurance.eyebrow}</p>
          <h1 className="mrs-h1 pdp__title">{product.title}</h1>

          <div className="pdp__sku">
            <span>SKU: {product.sku}</span>
            <button type="button" className="pdp__copy" onClick={copySku} aria-label={`Copy SKU ${product.sku}`}>
              {skuCopied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            </button>
            <span className="mrs-visually-hidden" aria-live="polite">
              {skuCopied ? 'SKU copied' : ''}
            </span>
          </div>

          <div className="pdp__price-block">
            {isPriceOnRequest ? (
              <>
                <p className="pdp__price">Price on request</p>
                <p className="pdp__price-note">Confirmed with your personalised quote</p>
              </>
            ) : (
              <>
                <p className="pdp__price">
                  {formatInr(effectivePrice)}
                  {product.compareAtPriceInr && Number(product.compareAtPriceInr) > effectivePrice && (
                    <s className="pdp__compare">{formatInr(product.compareAtPriceInr)}</s>
                  )}
                </p>
                <p className="pdp__price-note">
                  Inclusive of {Number(breakup.gstRatePercent)}% GST ·{' '}
                  <a href="#price-breakup" className="pdp__breakup-link" onClick={openBreakup} data-testid="view-breakup">
                    View price breakup
                  </a>
                </p>
                <ul className="pdp-assure" aria-label="Our assurances" data-testid="price-badges">
                  <li>
                    <Link href="/pages/return-policy#exchange-buyback">Lifetime Exchange {settings.exchangePercent}%</Link>
                  </li>
                  <li>
                    <Link href="/pages/return-policy#exchange-buyback">Buyback {settings.buybackPercent}%</Link>
                  </li>
                  {assurance.showBis && <li>BIS Hallmarked</li>}
                  {assurance.showLabBadge && <li>Certified by {CERT_LABS_TEXT}</li>}
                </ul>
              </>
            )}
            {stock === 'in_stock' && (
              <div className="pdp-stock" data-testid="stock-status">
                <p className="pdp-stock__line">
                  <span className="pdp-stock__dot" aria-hidden="true" /> In stock · Ready to ship
                </p>
                {settings.dispatchTimeText.trim() ? (
                  <p className="pdp-stock__dispatch" data-testid="dispatch-time">{settings.dispatchTimeText.trim()}</p>
                ) : null}
              </div>
            )}
            {stock === 'reserved' && (
              <div className="pdp-stock pdp-stock--sold" data-testid="stock-status">
                <p className="pdp-stock__line">Reserved</p>
                <p className="pdp-stock__dispatch">Someone is checking out with this piece. If payment is not completed within 30 minutes it becomes available again.</p>
              </div>
            )}
            {stock === 'sold' && (
              <div className="pdp-stock pdp-stock--sold" data-testid="stock-status">
                <p className="pdp-stock__line">Sold</p>
                <p className="pdp-stock__dispatch">This piece has been sold. Ask us about a similar design.</p>
              </div>
            )}
          </div>

          {customConfig?.eligible && customConfig.profile ? (
            <div className="pdp-media-toggle" role="group" aria-label="Design mode">
              <button type="button" className={optionButton(customMode)} onClick={() => setCustomMode(true)}>
                Bespoke customizer
              </button>
              <button type="button" className={optionButton(!customMode)} onClick={() => setCustomMode(false)}>
                Standard design
              </button>
            </div>
          ) : null}

          {showCustomizer && customConfig?.profile ? (
            <div className="pdp__block">
              <ProductCustomizer
                key={prefillDesign?.id || product.sku}
                sku={product.sku}
                productTitle={product.title}
                productCategory={product.category}
                profile={customConfig.profile}
                assignment={customConfig.assignment}
                initialSelections={prefillDesign?.selections}
                editingDesignId={prefillDesign?.id ?? null}
                editingDesignName={prefillDesign?.name ?? null}
                isCustomerLoggedIn={Boolean(customer)}
                priceAvailable={!isPriceOnRequest}
                onSelectionsChange={(_sel, swatchHex) => setActiveMetalSwatchHex(swatchHex)}
                onAddCustomToCart={async ({ selections, quote, customerDesignId }) => {
                  addToCart(product, {
                    metalPurity: quote.resolvedMetalPurity,
                    metalColor: quote.resolvedMetalColor,
                    ringSize: quote.resolvedRingSize || selectedRingSize,
                    unitPriceInr: Number(quote.unitPriceInr),
                    selections,
                    selectionSnapshot: quote.selectionSnapshot,
                    breakdownLines: quote.breakdownLines,
                    customerDesignId,
                  });
                }}
                onSaveDesign={async ({ name, selections, designId }) => {
                  const endpoint = designId
                    ? `${API_BASE_URL}/customer/designs/${encodeURIComponent(designId)}`
                    : `${API_BASE_URL}/customer/designs`;
                  const res = await storefrontFetch(endpoint, {
                    method: designId ? 'PATCH' : 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(
                      designId ? { name, selections } : { productHandleOrSku: product.sku, name, selections }
                    ),
                  });
                  const data = await res.json();
                  if (!res.ok) {
                    throw new CustomerFacingError(friendlyApiError(res.status, data, 'Unable to save design.'));
                  }
                  setPrefillDesign({ id: data.design.id, name: data.design.name, selections: data.design.selections });
                  return { id: data.design.id, name: data.design.name };
                }}
              />
            </div>
          ) : (
            <>
              {/* Metal purity / finish selectors only for pieces with a real stored specification. Without one the
                  API returns placeholder defaults (18K / YELLOW_GOLD) that are often wrong, so nothing is shown. */}
              {/* Pieces linked to the studio workbook have one stated purity / finish, shown under Specifications. */}
              {product.specificationVerified === true && !pricingSpec && (
                <>
                  <fieldset className="pdp__options">
                    <legend className="pdp__label">
                      Metal purity: <span>{selectedPurity === '950_PLATINUM' ? 'Pt 950' : selectedPurity}</span>
                    </legend>
                    {supportedPurities.map((purity) => (
                      <button key={purity} type="button" className={optionButton(selectedPurity === purity)} onClick={() => setSelectedPurity(purity)}>
                        {purity === '950_PLATINUM' ? 'Pt 950' : `${purity} Gold`}
                      </button>
                    ))}
                  </fieldset>
                  <fieldset className="pdp__options">
                    <legend className="pdp__label">
                      Metal finish: <span>{selectedColor}</span>
                    </legend>
                    {supportedColors.map((col) => (
                      <button key={col} type="button" className={optionButton(selectedColor === col)} onClick={() => setSelectedColor(col)}>
                        {col}
                      </button>
                    ))}
                  </fieldset>
                </>
              )}

              {isRing && (
                <RingSizePicker pieceSize={pieceRingSize} selected={selectedRingSize} onSelect={setSelectedRingSize} enquiryHref={sizeEnquiryLink} />
              )}

              <div className="pdp__ctas" ref={ctaRef}>
                {canBuyOnline ? (
                  <>
                    <button type="button" className="pdp-cta pdp-cta--outline" onClick={() => addCurrentToBag(true)}>
                      Add to bag
                    </button>
                    <button
                      type="button"
                      className="pdp-cta pdp-cta--primary"
                      onClick={() => {
                        addCurrentToBag(false);
                        router.push('/checkout');
                      }}
                    >
                      Buy now
                    </button>
                  </>
                ) : guestBuy ? (
                  <>
                    <a href={waLink} target="_blank" rel="noopener noreferrer" className="pdp-cta pdp-cta--outline">
                      <WhatsAppIcon size={18} /> WhatsApp enquiry
                    </a>
                    <button
                      type="button"
                      className="pdp-cta pdp-cta--primary"
                      onClick={() => {
                        addCurrentToBag(false);
                        router.push('/checkout');
                      }}
                    >
                      Buy now
                    </button>
                  </>
                ) : (
                  <>
                    <a href={waLink} target="_blank" rel="noopener noreferrer" className="pdp-cta pdp-cta--outline">
                      <WhatsAppIcon size={18} /> WhatsApp enquiry
                    </a>
                    <Link href={enquiryHref(product.sku)} className="pdp-cta pdp-cta--primary">
                      Book consultation
                    </Link>
                  </>
                )}
              </div>
            </>
          )}

          <div className="pdp-help">
            <div>
              <p className="pdp-help__title">Not sure which piece?</p>
              <p className="pdp-help__text">Our gemologists will guide you.</p>
            </div>
            <a href={`tel:+91${BUSINESS_INFO.supportPhone}`} className="pdp-help__call">
              <PhoneIcon size={16} /> {PHONE_DISPLAY}
            </a>
          </div>

          {/* Delivery: format check only — no courier API, so no courier name or delivery promise. */}
          <form
            className="pdp-delivery"
            onSubmit={(e) => {
              e.preventDefault();
              const trimmedPin = pincode.trim();
              if (/^[1-8]\d{5}$/.test(trimmedPin)) {
                setPincodeMessage(
                  `We deliver across India. Our team will confirm the delivery timeline for PIN ${trimmedPin} when you enquire.`
                );
              } else {
                setPincodeMessage('Please enter a valid 6-digit Indian PIN code (starting with 1–8).');
              }
            }}
          >
            <label htmlFor="pdp-pincode" className="pdp__label">
              Check delivery
            </label>
            <div className="pdp-delivery__row">
              <input
                id="pdp-pincode"
                type="text"
                inputMode="numeric"
                autoComplete="postal-code"
                maxLength={6}
                value={pincode}
                onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))}
                placeholder="Enter 6-digit PIN code"
                className="pdp-delivery__input"
              />
              <button type="submit" className="pdp-delivery__btn">
                Check
              </button>
            </div>
            <p className="pdp-delivery__msg" aria-live="polite">
              {pincodeMessage}
            </p>
          </form>

          {/* Server-computed price breakup: only when the piece has an approved live price. */}
          {!isPriceOnRequest && (
            <PriceBreakupSection
              breakup={breakup}
              spec={pricingSpec}
              sku={product.sku}
              total={effectivePrice}
              settings={settings}
              open={breakupOpen}
              onToggle={() => setBreakupOpen((o) => !o)}
            />
          )}

          <section className="pdp-specs" aria-labelledby="pdp-specs-title">
            <h2 id="pdp-specs-title" className="pdp-specs__head">
              Product details
            </h2>
            <div className="pdp-specs__body">
              {/* Linked pieces: specifications and price breakup sections below carry the details. */}
              {pricingSpec ? null : specRows.length > 0 ? (
                <dl className="pdp-specs__list">
                  {specRows.map((row) => (
                    <div key={row.label} className="pdp-specs__row">
                      <dt>{row.label}</dt>
                      <dd>{row.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="pdp-specs__note">{UNVERIFIED_SPEC_NOTE}</p>
              )}
              <dl className="pdp-specs__list">
                <div className="pdp-specs__row">
                  <dt>SKU</dt>
                  <dd>{product.sku}</dd>
                </div>
                <div className="pdp-specs__row">
                  <dt>Category</dt>
                  <dd>{product.category}</dd>
                </div>
              </dl>
              {product.description && <p className="pdp-specs__desc">{product.description}</p>}
            </div>
          </section>

          {/* Workbook facts (no price): only for a product linked to exactly one ProductPricingSpec row. */}
          {pricingSpec && (
            <PricingSpecSection
              spec={pricingSpec}
              sku={product.sku}
              goldWeightG={isPriceOnRequest ? null : breakup.computedNetMetalWeightGrams}
              labs={assurance.certLabs}
            />
          )}

          <ul className="pdp-trust" aria-label="Our assurances">
            {assurance.showBis && (
              <li>
                <BisTrustBadge />
              </li>
            )}
            {assurance.showLabBadge && (
              <li>
                <IgiTrustBadge />
              </li>
            )}
            <li>
              <BuybackTrustBadge buybackPercent={settings.buybackPercent} />
            </li>
          </ul>
          <p className="pdp-trust__returns">
            <ReturnLineIcon size={20} className="pdp-trust__icon" />
            <Link href="/pages/return-policy">{BUSINESS_INFO.returnWindowDays}-Day Returns</Link>
          </p>
        </div>
      </div>

      {relatedProducts.length > 0 && (
        <section className="mrs-section pdp-related" aria-labelledby="pdp-related-title">
          <div className="mrs-container">
            <p className="mrs-eyebrow mrs-center">Complete the look</p>
            <h2 id="pdp-related-title" className="mrs-h2 mrs-section-title">
              Pairs Beautifully With
            </h2>
            <div className="mrs-grid mrs-grid--four">
              {relatedProducts.map((rel) => (
                <ProductCard key={rel.sku} product={rel} />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Sticky enquiry bar: appears once the main CTAs scroll out of view. */}
      <div className={`pdp-sticky ${showStickyBar ? 'is-visible' : ''}`} role="region" aria-label="Enquire about this piece" aria-hidden={!showStickyBar}>
        <div className="mrs-container pdp-sticky__inner">
          <div className="pdp-sticky__item">
            <SafeImage
              src={gallery[0]}
              {...productThumbnailSources(gallery[0] ?? '', '44px')}
              alt=""
              width={44}
              height={44}
              className="pdp-sticky__thumb"
            />
            <div className="pdp-sticky__text">
              <span className="pdp-sticky__name">{product.title}</span>
              <span className="pdp-sticky__price">{isPriceOnRequest ? 'Price on request' : formatInr(effectivePrice)}</span>
            </div>
          </div>
          {canBuyOnline ? (
            <button type="button" className="pdp-sticky__btn" onClick={() => addCurrentToBag(true)} tabIndex={showStickyBar ? 0 : -1}>
              Add to bag
            </button>
          ) : guestBuy ? (
            <button
              type="button"
              className="pdp-sticky__btn"
              tabIndex={showStickyBar ? 0 : -1}
              onClick={() => {
                addCurrentToBag(false);
                router.push('/checkout');
              }}
            >
              Buy now
            </button>
          ) : (
            <Link href={enquiryHref(product.sku)} className="pdp-sticky__btn" tabIndex={showStickyBar ? 0 : -1}>
              Enquire
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
