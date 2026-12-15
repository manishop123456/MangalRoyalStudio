'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useStorefront } from '../StorefrontShell';
import { SafeImage } from '../SafeImage';
import { THEME_IMAGES } from '../../lib/storefront-data';
import { productImageSources } from '../../lib/product-image-sources';
import { CHECKOUT_ENABLED } from '../../lib/commerce-mode';
import { CUSTOMIZE_HREF, whatsappHref } from '../../lib/site-links';
import { BUSINESS_INFO } from '../../lib/business-info';
import {
  categoryTileImage,
  countByCategory,
  linesFor,
  MEGA_COLUMN_VISIBLE,
  megaPanelLinkCount,
  MIN_DROPDOWN_LINKS,
  shapeLinksFor,
  STUDIO_LINKS,
  styleLinksFor,
  visibleCategories,
  type MenuLink,
  type NavCategory,
} from '../../lib/catalogue-nav';
import {
  AccountIcon,
  BagIcon,
  ChevronDownIcon,
  CloseIcon,
  HeartIcon,
  MenuIcon,
  PhoneIcon,
  SearchIcon,
  WhatsAppIcon,
} from './icons';

const ANNOUNCE_KEY = 'mrs-announce-dismissed';
const PHONE_DISPLAY = BUSINESS_INFO.supportPhone.replace(/^(\d{5})(\d{5})$/, '$1 $2');

/* ---------------------------------------------------------------- Announcement bar */

export function AnnouncementBar() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div className="mrs-announce" role="region" aria-label="Announcement">
      <p className="mrs-announce__text">
        <span className="mrs-announce__long">IGI, SGL &amp; IDT certified lab-grown diamonds, set in BIS-hallmarked gold</span>
        <span className="mrs-announce__short">IGI, SGL &amp; IDT certified diamonds · BIS-hallmarked gold</span>
      </p>
      <button
        type="button"
        className="mrs-announce__close"
        aria-label="Dismiss announcement"
        onClick={() => {
          try {
            sessionStorage.setItem(ANNOUNCE_KEY, '1');
          } catch {
            // Storage unavailable: dismiss for this page view only.
          }
          document.documentElement.setAttribute('data-announce-dismissed', '');
          setDismissed(true);
        }}
      >
        <CloseIcon size={16} />
      </button>
    </div>
  );
}

/* ---------------------------------------------------------------- Mega menu panel */

function MenuColumn({ title, links }: { title: string; links: MenuLink[] }) {
  // A long column shows its first MEGA_COLUMN_VISIBLE links and a "See more" toggle for the rest: nothing is dropped.
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const overflow = links.length > MEGA_COLUMN_VISIBLE;
  const shown = overflow && !expanded ? links.slice(0, MEGA_COLUMN_VISIBLE - 1) : links;
  return (
    <div className="mrs-mega__col">
      <p className="mrs-mega__heading">{title}</p>
      <ul className="mrs-mega__list" id={listId}>
        {shown.map((l) => (
          <li key={l.href + l.label}>
            {l.external ? (
              <a href={l.href} target="_blank" rel="noopener noreferrer" className="mrs-mega__link">
                {l.label}
              </a>
            ) : (
              <Link href={l.href} className="mrs-mega__link">
                {l.label}
                {l.count ? <span className="mrs-mega__count">{l.count}</span> : null}
              </Link>
            )}
          </li>
        ))}
      </ul>
      {overflow && (
        <button
          type="button"
          className="mrs-mega__more"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? 'See less' : `See more (${links.length - (MEGA_COLUMN_VISIBLE - 1)})`}
        </button>
      )}
    </div>
  );
}

function MegaPanel({ cat, id, open }: { cat: NavCategory; id: string; open: boolean }) {
  const { products } = useStorefront();
  const shapes = shapeLinksFor(cat, products);
  const count = countByCategory(products).get(cat.handle) || 0;
  const promoSrc = categoryTileImage(cat, products);
  return (
    <div id={id} className={`mrs-mega ${open ? 'is-open' : ''}`} role="region" aria-label={`${cat.label} menu`}>
      <div className={`mrs-mega__inner ${shapes.length ? 'has-shapes' : ''}`}>
        <MenuColumn title="Shop by style" links={styleLinksFor(cat, products)} />
        {/* Shapes column only when ACTIVE pieces in this category carry diamond-shape data. */}
        {shapes.length > 0 && <MenuColumn title="Shop by shape" links={shapes} />}
        <MenuColumn title="The Studio" links={STUDIO_LINKS} />
        <Link href={`/collections/${cat.handle}`} className="mrs-mega__promo" tabIndex={open ? 0 : -1}>
          <span className="mrs-mega__promo-media">
            <SafeImage
              src={promoSrc}
              {...productImageSources(promoSrc, '200px', [200, 400])}
              alt=""
              width={200}
              height={200}
              loading="lazy"
              decoding="async"
              className="mrs-mega__promo-img"
            />
          </span>
          <span className="mrs-mega__promo-body">
            <span className="mrs-mega__promo-eyebrow">Explore the collection</span>
            <span className="mrs-mega__promo-title">{cat.label}</span>
            {count > 0 && <span className="mrs-mega__promo-count">{count} designs</span>}
            <span className="mrs-mega__promo-cta">View all {cat.label.toLowerCase()}</span>
          </span>
        </Link>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Mobile drawer */

function MobileDrawer({ onClose }: { onClose: () => void }) {
  const { products, productsLoading, customer, canPurchase } = useStorefront();
  const cats = visibleCategories(products, !productsLoading);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Tab' && panelRef.current) {
        // Keep keyboard focus inside the drawer.
        const focusables = panelRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])');
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  return (
    <div className="mrs-drawer" role="dialog" aria-modal="true" aria-label="Menu" ref={panelRef}>
      <div className="mrs-drawer__top">
        <Link href="/" onClick={onClose} className="mrs-drawer__logo" aria-label="Mangal Royal Studio home">
          <SafeImage src={THEME_IMAGES.headerLogo} alt="Mangal Royal Studio" width={180} height={55} />
        </Link>
        <button type="button" ref={closeRef} className="mrs-icon-btn" onClick={onClose} aria-label="Close menu">
          <CloseIcon size={22} />
        </button>
      </div>

      <nav className="mrs-drawer__body" aria-label="Mobile">
        <ul className="mrs-drawer__list">
          <li className="mrs-drawer__item">
            <Link href="/" onClick={onClose} className="mrs-drawer__toggle">
              <span>Home</span>
            </Link>
          </li>
          <li className="mrs-drawer__item">
            <Link href="/collections/all" onClick={onClose} className="mrs-drawer__toggle">
              <span>All Jewellery</span>
            </Link>
          </li>
        </ul>

        <p className="mrs-eyebrow mrs-drawer__label">Jewellery</p>
        {/* Flat links, no accordions: each category, then its product lines (always visible, indented). */}
        <ul className="mrs-drawer__list">
          {cats.map((cat) => {
            const lines = [...linesFor(cat, products), ...shapeLinksFor(cat, products)];
            return (
              <li key={cat.handle} className="mrs-drawer__item">
                <Link href={`/collections/${cat.handle}`} onClick={onClose} className="mrs-drawer__toggle">
                  <span>{cat.label}</span>
                </Link>
                {lines.length > 0 && (
                  <ul className="mrs-drawer__sub mrs-drawer__sub--lines">
                    {lines.map((l) => (
                      <li key={l.href}>
                        <Link href={l.href} onClick={onClose} className="mrs-drawer__sublink">
                          {l.label}
                          {l.count ? <span className="mrs-mega__count">{l.count}</span> : null}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>

        <p className="mrs-eyebrow mrs-drawer__label">The Studio</p>
        <ul className="mrs-drawer__list mrs-drawer__list--plain">
          {STUDIO_LINKS.map((l) => (
            <li key={l.label}>
              {l.external ? (
                <a href={l.href} target="_blank" rel="noopener noreferrer" className="mrs-drawer__plain">
                  {l.label}
                </a>
              ) : (
                <Link href={l.href} onClick={onClose} className="mrs-drawer__plain">
                  {l.label}
                </Link>
              )}
            </li>
          ))}
          <li>
            <Link href="/pages/about-us" onClick={onClose} className="mrs-drawer__plain">
              About Us
            </Link>
          </li>
          <li>
            <Link href={customer ? '/account' : '/account/login'} onClick={onClose} className="mrs-drawer__plain">
              {customer ? `My Account (${customer.firstName})` : 'Sign In / Create Account'}
            </Link>
          </li>
          {canPurchase && (
            <li>
              <Link href="/pages/order-tracking" onClick={onClose} className="mrs-drawer__plain">
                Track Order
              </Link>
            </li>
          )}
        </ul>
      </nav>

      <div className="mrs-drawer__contact">
        <a href={`tel:+91${BUSINESS_INFO.supportPhone}`} className="mrs-drawer__cta mrs-drawer__cta--outline">
          <PhoneIcon size={18} /> Call {PHONE_DISPLAY}
        </a>
        <a href={whatsappHref()} target="_blank" rel="noopener noreferrer" className="mrs-drawer__cta">
          <WhatsAppIcon size={18} /> WhatsApp
        </a>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Search dialog */

function SearchDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="mrs-search" role="dialog" aria-modal="true" aria-label="Search the catalogue" onClick={onClose}>
      <div className="mrs-search__panel" onClick={(e) => e.stopPropagation()}>
        <form
          className="mrs-search__form"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            onClose();
            router.push(`/search?q=${encodeURIComponent(query)}`);
          }}
        >
          <SearchIcon size={20} className="mrs-search__icon" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search rings, earrings, bracelets or a SKU"
            aria-label="Search jewellery"
            autoFocus
            className="mrs-search__input"
          />
          <button type="submit" className="mrs-btn mrs-btn--primary mrs-search__submit">
            Search
          </button>
        </form>
        <button type="button" className="mrs-icon-btn mrs-search__close" onClick={onClose} aria-label="Close search">
          <CloseIcon size={20} />
        </button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- Header */

export function SiteHeader() {
  const pathname = usePathname();
  const { products, productsLoading, wishlistHandles, customer, cart, setCartDrawerOpen, canPurchase } = useStorefront();
  const cats = visibleCategories(products, !productsLoading);
  const [condensed, setCondensed] = useState(false);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const baseId = useId();

  useEffect(() => {
    const onScroll = () => setCondensed(window.scrollY > 40);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Close menus on navigation.
  useEffect(() => {
    setOpenMenu(null);
    setDrawerOpen(false);
  }, [pathname]);

  const cancelClose = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimer.current = setTimeout(() => setOpenMenu(null), 150);
  }, [cancelClose]);

  const totalCartCount = cart.reduce((sum, i) => sum + i.quantity, 0);
  const isActive = (href: string) => pathname === href || pathname?.startsWith(`${href}/`);

  const iconLinks = (
    <>
      <Link href="/pages/wishlist" className="mrs-icon-btn" aria-label={`Wishlist (${wishlistHandles.length})`}>
        <HeartIcon size={20} />
        {wishlistHandles.length > 0 && <span className="mrs-icon-badge">{wishlistHandles.length}</span>}
      </Link>
      <Link href={customer ? '/account' : '/account/login'} className="mrs-icon-btn" aria-label="Account">
        <AccountIcon size={20} />
      </Link>
      {/* Shopping bag only exists when online checkout is live (see lib/commerce-mode.ts). */}
      {canPurchase && (
        <button type="button" className="mrs-icon-btn" onClick={() => setCartDrawerOpen(true)} aria-label="Shopping bag">
          <BagIcon size={20} />
          {totalCartCount > 0 && <span className="mrs-icon-badge">{totalCartCount}</span>}
        </button>
      )}
    </>
  );

  return (
    <>
      <header className={`mrs-header ${condensed ? 'is-condensed' : ''}`}>
        <div className="mrs-header__bar">
          {/* Mobile left: menu + search */}
          <div className="mrs-header__mobile-left">
            <button type="button" className="mrs-icon-btn" onClick={() => setDrawerOpen(true)} aria-label="Open menu">
              <MenuIcon size={22} />
            </button>
            <button type="button" className="mrs-icon-btn" onClick={() => setSearchOpen(true)} aria-label="Search jewellery">
              <SearchIcon size={20} />
            </button>
          </div>

          <Link href="/" className="mrs-header__logo" aria-label="Mangal Royal Studio home">
            <SafeImage src={THEME_IMAGES.headerLogo} alt="Mangal Royal Studio" width={180} height={55} fetchPriority="high" />
          </Link>

          <nav className="mrs-nav" aria-label="Main">
            <ul className="mrs-nav__list">
              <li className="mrs-nav__item">
                <Link href="/" className={`mrs-nav__link ${pathname === '/' ? 'is-active' : ''}`}>
                  Home
                </Link>
              </li>
              <li className="mrs-nav__item">
                <Link href="/collections/all" className={`mrs-nav__link ${isActive('/collections/all') ? 'is-active' : ''}`}>
                  All Jewellery
                </Link>
              </li>
              {cats.map((cat) => {
                const panelId = `${baseId}-${cat.handle}`;
                const open = openMenu === cat.handle;
                const navLink = (
                  <Link href={`/collections/${cat.handle}`} className={`mrs-nav__link ${isActive(`/collections/${cat.handle}`) ? 'is-active' : ''}`}>
                    {cat.label}
                  </Link>
                );
                // A panel that would show fewer than MIN_DROPDOWN_LINKS links is not offered: plain link, no chevron.
                if (megaPanelLinkCount(cat, products) < MIN_DROPDOWN_LINKS) {
                  return (
                    <li key={cat.handle} className="mrs-nav__item">
                      {navLink}
                    </li>
                  );
                }
                return (
                  <li
                    key={cat.handle}
                    className="mrs-nav__item"
                    onMouseEnter={() => {
                      cancelClose();
                      setOpenMenu(cat.handle);
                    }}
                    onMouseLeave={scheduleClose}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && open) {
                        setOpenMenu(null);
                        (e.currentTarget.querySelector('.mrs-nav__toggle') as HTMLElement | null)?.focus();
                      }
                    }}
                    onBlur={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpenMenu(null);
                    }}
                  >
                    {navLink}
                    <button
                      type="button"
                      className="mrs-nav__toggle"
                      aria-expanded={open}
                      aria-controls={panelId}
                      aria-label={`${cat.label} menu`}
                      onClick={() => setOpenMenu(open ? null : cat.handle)}
                    >
                      <ChevronDownIcon size={12} strokeWidth={1.8} />
                    </button>
                    <MegaPanel cat={cat} id={panelId} open={open} />
                  </li>
                );
              })}
              <li className="mrs-nav__item">
                <Link href={CUSTOMIZE_HREF} className="mrs-nav__link">
                  Customize
                </Link>
              </li>
              <li className="mrs-nav__item">
                <Link href="/pages/about-us" className={`mrs-nav__link ${isActive('/pages/about-us') ? 'is-active' : ''}`}>
                  About Us
                </Link>
              </li>
            </ul>
          </nav>

          <div className="mrs-header__icons">
            <button type="button" className="mrs-icon-btn mrs-header__desktop-only" onClick={() => setSearchOpen(true)} aria-label="Search jewellery">
              <SearchIcon size={20} />
            </button>
            {iconLinks}
          </div>
        </div>
      </header>

      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
      {drawerOpen && <MobileDrawer onClose={() => setDrawerOpen(false)} />}
    </>
  );
}
