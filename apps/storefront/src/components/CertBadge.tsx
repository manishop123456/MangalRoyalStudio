import React from 'react';
import type { CertLab } from '../lib/product-assurance';

/**
 * Official logo files, supplied by the owner from each lab's own brand/media kit (see public/certs/README.txt).
 * null = no official file yet: the badge shows the lab's name as text, never a stand-in logo.
 */
export const CERT_LOGOS: Record<CertLab, string | null> = { IGI: null, SGL: null, IDT: null };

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
      {logo ? <img src={logo} alt={`${lab} logo`} className="cert-badge__logo" height={28} /> : <span className="cert-badge__mark" aria-hidden="true">{lab}</span>}
      <span>{lab} Certified</span>
    </span>
  );
}
