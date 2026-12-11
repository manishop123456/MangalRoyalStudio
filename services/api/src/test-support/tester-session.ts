/**
 * Checkout is signed-in purchase testers only while Razorpay is in TEST mode. Tests that check out use this to
 * get a session for an account with the given email (created or reused in the JSON store, verified, with a
 * random password) that is on the app's purchase tester list.
 */
import crypto from 'node:crypto';
import { ROLE_PERMISSIONS } from '@mrs/shared';
import { JsonRuntimeBackend } from '../db/runtime-backend.js';
import { signAdminToken, signCustomerToken } from '../middleware/auth.js';
import { dbStore, hashPassword, type DataStore } from '../store/data-store.js';

type Invoke = (opts: {
  method: 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
}) => Promise<{ status: number }>;

export function ownerAdminToken(): string {
  return signAdminToken({
    id: 'usr-owner-1',
    email: 'owner@mangalroyalstudio.com',
    role: 'OWNER',
    permissions: [...ROLE_PERMISSIONS.OWNER],
  });
}

/** Ensures a verified account for this email exists in the JSON store; returns its id. */
export async function ensureCustomer(email: string, store: DataStore = dbStore, phone = '+919800012345'): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const existing = store.getState().customers.find((c) => c.email === normalized);
  if (existing) {
    existing.emailVerified = true;
    existing.passwordHash ||= hashPassword(`T-${crypto.randomBytes(12).toString('base64url')}`);
    existing.phone ||= phone;
    existing.isActive = true;
    store.persist();
    return existing.id;
  }
  const created = await new JsonRuntimeBackend(store).createCustomer({
    email: normalized,
    firstName: 'Test',
    lastName: 'Buyer',
    phone,
    passwordHash: hashPassword(`T-${crypto.randomBytes(12).toString('base64url')}`),
    emailVerified: true,
  });
  return created.id;
}

/** Adds the email to this app's purchase tester list (owner action). */
export async function addTester(invoke: Invoke, email: string): Promise<void> {
  const res = await invoke({
    method: 'POST',
    url: '/api/admin/purchase-testers',
    headers: { authorization: `Bearer ${ownerAdminToken()}` },
    body: { email },
  });
  if (res.status !== 201) throw new Error(`Could not add purchase tester (${res.status}).`);
}

/** Authorization header for a signed-in purchase tester with this email. */
export async function testerHeaders(invoke: Invoke, email: string, store: DataStore = dbStore): Promise<Record<string, string>> {
  const normalized = email.trim().toLowerCase();
  const id = await ensureCustomer(normalized, store);
  await addTester(invoke, normalized);
  return { authorization: `Bearer ${signCustomerToken({ id, email: normalized })}` };
}
