'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { SafeImage } from '../SafeImage';
import { THEME_IMAGES, withShopifyImageWidth } from '../../lib/storefront-data';
import { APPOINTMENT_HREF, CUSTOMIZE_HREF, STORE_MAPS_HREF, whatsappHref } from '../../lib/site-links';
import { BUSINESS_INFO } from '../../lib/business-info';
import { NAV_CATEGORIES } from '../../lib/catalogue-nav';
import { MinusIcon, PlusIcon } from './icons';

const PHONE_DISPLAY = BUSINESS_INFO.supportPhone.replace(/^(\d{5})(\d{5})$/, '$1 $2');

type FooterLink = { label: string; href: string; external?: boolean };

// Policies with unconfirmed claims (e.g. the warranty / buyback page) are intentionally not linked here.
const COLUMNS: { title: string; links: FooterLink[] }[] = [
  {
    title: 'The Studio',
    links: [
      { label: 'About Us', href: '/pages/about-us' },
      { label: 'Book a Consultation', href: APPOINTMENT_HREF },
      { label: 'Customize', href: CUSTOMIZE_HREF },
      { label: 'Visit the Studio', href: STORE_MAPS_HREF, external: true },
    ],
  },
  {
    title: 'Jewellery',
    links: [
      { label: 'All Jewellery', href: '/collections/all' },
      { label: 'Bestsellers', href: '/collections/best-sellers' },
      ...NAV_CATEGORIES.map((c) => ({ label: c.label, href: `/collections/${c.handle}` })),
    ],
  },
  {
    title: 'Policies',
    links: [
      { label: 'Terms of Use & Sale', href: '/pages/terms-of-service' },
      { label: 'Privacy Policy', href: '/pages/privacy-policy' },
      { label: 'Returns & Exchange', href: '/pages/return-policy' },
      { label: 'Refund Policy', href: '/pages/refund-policy' },
      { label: 'Shipping & Delivery', href: '/pages/shipping-policy' },
      { label: 'Cancellation Policy', href: '/pages/cancellation-policy' },
      { label: 'Grievance Redressal', href: '/pages/grievance-redressal' },
    ],
  },
  {
    title: 'Customer Care',
    links: [
      { label: 'Contact Us', href: '/pages/contact' },
      { label: 'Jewellery Care Guide', href: '/pages/care-guide' },
      { label: 'Wishlist', href: '/pages/wishlist' },
      { label: 'WhatsApp Us', href: whatsappHref(), external: true },
      { label: BUSINESS_INFO.supportEmail, href: `mailto:${BUSINESS_INFO.supportEmail}` },
    ],
  },
];

function FooterLinkItem({ link }: { link: FooterLink }) {
  return link.external ? (
    <a href={link.href} target="_blank" rel="noopener noreferrer" className="mrs-footer__link">
      {link.label}
    </a>
  ) : (
    <Link href={link.href} className="mrs-footer__link">
      {link.label}
    </Link>
  );
}

/** Desktop: open columns. Mobile: each column is an accordion (content stays in the HTML for crawlers). */
function FooterColumn({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`mrs-footer__col ${open ? 'is-open' : ''}`}>
      <h2 className="mrs-footer__heading">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="mrs-footer__toggle">
          <span>{title}</span>
          <span className="mrs-footer__toggle-icon">{open ? <MinusIcon size={16} /> : <PlusIcon size={16} />}</span>
        </button>
      </h2>
      <div id={id} className="mrs-footer__panel">
        {children}
      </div>
    </div>
  );
}

export function SiteFooter() {
  return (
    <footer id="MRSFooter" className="mrs-footer">
      <div className="mrs-container">
        <div className="mrs-footer__brand">
          <SafeImage
            src={withShopifyImageWidth(THEME_IMAGES.footerLogo, 240)}
            alt="Mangal Royal Studio"
            width={96}
            height={96}
            loading="lazy"
            className="mrs-footer__logo"
          />
          <p className="mrs-footer__tagline">
            Designed for every day. Treasured for a lifetime. A unit of Mangal Royal Jewels Pvt Ltd — since 1975.
          </p>
        </div>

        <div className="mrs-footer__grid">
          {COLUMNS.map((col) => (
            <FooterColumn key={col.title} title={col.title} id={`footer-${col.title.replace(/\s+/g, '-').toLowerCase()}`}>
              <ul className="mrs-footer__list">
                {col.links.map((link) => (
                  <li key={link.label}>
                    <FooterLinkItem link={link} />
                  </li>
                ))}
              </ul>
            </FooterColumn>
          ))}

          {/* Social profile links are omitted until the owner supplies verified profile URLs. */}
          <FooterColumn title="Contact" id="footer-contact">
            <address className="mrs-footer__address">
              {BUSINESS_INFO.address}
            </address>
            <ul className="mrs-footer__list">
              <li>
                <a href={`tel:+91${BUSINESS_INFO.supportPhone}`} className="mrs-footer__link">
                  Call {PHONE_DISPLAY}
                </a>
              </li>
              <li>
                <a href={STORE_MAPS_HREF} target="_blank" rel="noopener noreferrer" className="mrs-footer__link">
                  Get Directions
                </a>
              </li>
              <li className="mrs-footer__hours">{BUSINESS_INFO.supportHours}</li>
            </ul>
          </FooterColumn>
        </div>

        <div className="mrs-footer__bottom">
          <p className="mrs-footer__copy">
            © 2026 Mangal Royal Studio · A unit of Mangal Royal Jewels Pvt Ltd · Developed by Fireflyz Tech
          </p>
          <p className="mrs-footer__seo">
            {NAV_CATEGORIES.map((c, i) => (
              <React.Fragment key={c.handle}>
                {i > 0 && <span aria-hidden="true"> · </span>}
                <Link href={`/collections/${c.handle}`}>Lab-grown diamond {c.label.toLowerCase()}</Link>
              </React.Fragment>
            ))}
          </p>
        </div>
      </div>
    </footer>
  );
}
