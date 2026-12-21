import React from 'react';
import { CERT_LABS_TEXT, type CertLab } from '../lib/product-assurance';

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
      {logo ? <img src={logo} alt={`${lab} logo`} className="cert-badge__logo" height={28} width={59} /> : <span className="cert-badge__mark" aria-hidden="true">{lab}</span>}
      <span>{lab} Certified</span>
    </span>
  );
}

/**
 * The trust-row badge for every diamond piece: the IGI name as text (until the official logo file is supplied) beside the text
 * "Certified by IGI · SGL · IDT". SGL and IDT are named in text only until their official logo files are supplied;
 * no look-alike logo is ever drawn.
 */
export function LabsCertBadge({ className }: { className?: string }) {
  const logo = CERT_LOGOS.IGI;
  return (
    <span className={`cert-badge cert-badge--labs ${className ?? ''}`} data-testid="cert-badge-labs">
      {logo ? <img src={logo} alt="IGI logo" className="cert-badge__logo" height={28} width={59} /> : <span className="cert-badge__mark" aria-hidden="true">IGI</span>}
      <span>Certified by {CERT_LABS_TEXT}</span>
    </span>
  );
}
