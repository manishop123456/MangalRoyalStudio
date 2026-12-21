import React from 'react';
import { CERT_LABS_TEXT, type CertLab } from '../lib/product-assurance';

/**
 * Official logo files, supplied by the owner from each lab's own brand/media kit (see public/certs/README.txt).
 * null = no official file yet: the badge shows the lab's name as text, never a stand-in logo.
 */
export const CERT_LOGOS: Record<CertLab, string | null> = { IGI: '/certs/igi.png', SGL: null, IDT: null };

const LAB_NAME: Record<CertLab, string> = {
  IGI: 'International Gemological Institute',
  SGL: 'SGL',
  IDT: 'IDT',
};

/** "IGI Certified" style badge for ONE lab named by the product's own record. */
export function CertBadge({ lab, className }: { lab: CertLab; className?: string }) {
  const logo = CERT_LOGOS[lab];
  return (
    <span className={`cert-badge cert-badge--${lab.toLowerCase()} ${className ?? ''}`} data-testid={`cert-badge-${lab.toLowerCase()}`} title={`Diamonds certified by ${LAB_NAME[lab]}`}>
      {logo ? <img src={logo} alt={`${lab} logo`} className="cert-badge__logo" height={28} width={59} /> : <span className="cert-badge__mark" aria-hidden="true">{lab}</span>}
      <span>{lab} Certified</span>
    </span>
  );
}


/**
 * Trust-row badge: an official logo file (used as supplied, never recoloured or re-cropped) with two lines of live
 * text underneath. Every logo gets the same CSS height; the width follows the file's own proportions.
 */
export function TrustLogoBadge({
  src,
  alt,
  width,
  height,
  line1,
  line2,
  testId,
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
  line1: string;
  line2: string;
  testId: string;
}) {
  return (
    <span className="trust-badge" data-testid={testId}>
      <img src={src} alt={alt} width={width} height={height} className="trust-badge__logo" />
      <span className="trust-badge__text">
        <span>{line1}</span>
        <span>{line2}</span>
      </span>
    </span>
  );
}

export const BisTrustBadge = () => (
  <TrustLogoBadge src="/certs/bis.png" alt="BIS Hallmark – Bureau of Indian Standards" width={310} height={231} line1="100% BIS" line2="Hallmarked Jewellery" testId="trust-badge-bis" />
);

/** Diamond pieces only (the caller decides). SGL and IDT are named in text; only the IGI logo file exists. */
export const IgiTrustBadge = () => (
  <TrustLogoBadge src="/certs/igi.png" alt="IGI – International Gemological Institute" width={485} height={239} line1="Certified by" line2={CERT_LABS_TEXT} testId="trust-badge-igi" />
);

/** Percentages come from the admin "Product Page Settings" (the same values the policy page and price breakup use). */
export const BuybackTrustBadge = ({ buybackPercent }: { buybackPercent: number }) => (
  <TrustLogoBadge
    src="/certs/buyback.png"
    alt={`Lifetime exchange and ${buybackPercent}% buyback`}
    width={213}
    height={216}
    line1="Lifetime Exchange"
    line2={`${buybackPercent}% Buyback`}
    testId="trust-badge-buyback"
  />
);
