/**
 * Optional Resend integration for transactional email and newsletter contacts.
 *
 * Activated strictly by environment variables so deploys without Resend
 * credentials continue using Strapi Cloud's built-in email provider without
 * changes to `config/plugins.ts`.
 *
 * Like `email.ts`, nothing here throws: a transient Resend outage must never
 * reject a visitor's form submission after it has been stored in Strapi, and
 * recipient addresses are omitted from log lines.
 */

import type { Core } from '@strapi/strapi';
import { Resend } from 'resend';
import type { OutgoingEmail } from './email';

export interface NewsletterContact {
  email: string;
  firstName: string;
  lastName?: string;
}

let cachedApiKey: string | undefined;
let cachedClient: Resend | null = null;
let warnedMissingFrom = false;

function getResendClient(): Resend | null {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) return null;

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new Resend(apiKey);
    cachedApiKey = apiKey;
  }

  return cachedClient;
}

function getFromAddress(): string | undefined {
  return process.env.RESEND_FROM_EMAIL?.trim() || undefined;
}

function getSegmentId(): string | undefined {
  return (
    process.env.RESEND_SEGMENT_ID?.trim() ||
    process.env.RESEND_AUDIENCE_ID?.trim() ||
    undefined
  );
}

/**
 * Returns true when Resend is configured to handle transactional sends.
 *
 * Requires both an API key and an explicit `RESEND_FROM_EMAIL` on a verified
 * sending domain so setting an API key alone cannot fail sends with an
 * unverified sender.
 */
export function isResendEmailConfigured(strapi?: Core.Strapi): boolean {
  const hasKey = Boolean(process.env.RESEND_API_KEY?.trim());
  if (!hasKey) return false;

  const hasFrom = Boolean(getFromAddress());
  if (!hasFrom && !warnedMissingFrom) {
    warnedMissingFrom = true;
    strapi?.log.warn(
      '[email] RESEND_API_KEY is set without RESEND_FROM_EMAIL; falling back to Strapi email provider'
    );
  }

  return hasFrom;
}

/** Sends one transactional message through Resend. Never throws. */
export async function sendViaResend(
  strapi: Core.Strapi,
  email: OutgoingEmail
): Promise<boolean> {
  const client = getResendClient();
  const from = getFromAddress();
  if (!client || !from) return false;

  try {
    const { error } = await client.emails.send({
      from,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
      replyTo: email.replyTo,
    });

    if (error) {
      strapi.log.error(
        `[email] failed to send "${email.subject}" via Resend: ${error.message}`
      );
      return false;
    }

    strapi.log.info(`[email] sent "${email.subject}" via Resend`);
    return true;
  } catch (error) {
    strapi.log.error(
      `[email] failed to send "${email.subject}" via Resend: ${describeError(error)}`
    );
    return false;
  }
}

/**
 * Upserts a newsletter subscriber in Resend Contacts (and optional Segment)
 * so Resend Broadcasts can send newsletters with built-in one-click unsubscribe.
 */
export async function syncResendContact(
  strapi: Core.Strapi,
  contact: NewsletterContact,
  isUpdate: boolean
): Promise<boolean> {
  const client = getResendClient();
  if (!client) return false;

  const segmentId = getSegmentId();

  try {
    if (isUpdate) {
      const updated = await updateExistingContact(
        strapi,
        client,
        contact,
        segmentId
      );
      if (updated) {
        strapi.log.info('[resend] synced existing newsletter contact');
        return true;
      }
    }

    const { error: createError } = await client.contacts.create({
      email: contact.email,
      firstName: contact.firstName,
      lastName: contact.lastName,
      unsubscribed: false,
      segments: segmentId ? [{ id: segmentId }] : undefined,
    });

    if (!createError) {
      strapi.log.info('[resend] synced newsletter contact');
      return true;
    }

    // Contact may already exist in Resend even on a fresh Strapi record
    // (e.g. deleted and re-added in Strapi). Fall back to update + segment add.
    if (!isUpdate) {
      const updated = await updateExistingContact(
        strapi,
        client,
        contact,
        segmentId
      );
      if (updated) {
        strapi.log.info('[resend] updated pre-existing newsletter contact');
        return true;
      }
    }

    strapi.log.error(
      `[resend] failed to sync newsletter contact: ${createError.message}`
    );
    return false;
  } catch (error) {
    strapi.log.error(
      `[resend] failed to sync newsletter contact: ${describeError(error)}`
    );
    return false;
  }
}

async function updateExistingContact(
  strapi: Core.Strapi,
  client: Resend,
  contact: NewsletterContact,
  segmentId: string | undefined
): Promise<boolean> {
  // Deliberately omit `unsubscribed` so an unverified public form submission
  // cannot reverse a recipient's existing opt-out in Resend.
  const { error: updateError } = await client.contacts.update({
    email: contact.email,
    firstName: contact.firstName,
    ...(contact.lastName !== undefined ? { lastName: contact.lastName } : {}),
  });

  if (updateError) return false;

  if (segmentId) {
    const { error: segmentError } = await client.contacts.segments.add({
      email: contact.email,
      segmentId,
    });
    if (segmentError) {
      strapi.log.warn(
        `[resend] contact updated but segment add failed: ${segmentError.message}`
      );
    }
  }

  return true;
}

const NEWSLETTER_UID = 'api::newsletter-subscriber.newsletter-subscriber';

/** Marks a contact unsubscribed in Resend when staff deactivate or delete them. */
export async function unsubscribeResendContact(
  strapi: Core.Strapi,
  email: string
): Promise<boolean> {
  const client = getResendClient();
  if (!client) return false;

  try {
    const { error } = await client.contacts.update({
      email,
      unsubscribed: true,
    });

    if (error) {
      strapi.log.warn(
        `[resend] failed to unsubscribe newsletter contact: ${error.message}`
      );
      return false;
    }

    strapi.log.info('[resend] unsubscribed newsletter contact');
    return true;
  } catch (error) {
    strapi.log.warn(
      `[resend] failed to unsubscribe newsletter contact: ${describeError(error)}`
    );
    return false;
  }
}

/**
 * Propagates Strapi admin opt-outs (deactivating or deleting a subscriber) to
 * Resend so removed subscribers stop receiving broadcasts.
 */
export function syncNewsletterOptOuts(strapi: Core.Strapi): void {
  strapi.documents.use(async (context, next) => {
    if (context.uid !== NEWSLETTER_UID) return next();

    if (context.action === 'delete') {
      const documentId =
        'documentId' in context.params ? context.params.documentId : undefined;
      const existing = documentId
        ? await strapi.documents(NEWSLETTER_UID).findOne({
            documentId,
            fields: ['email'],
          })
        : null;

      const result = await next();

      if (existing?.email) {
        await unsubscribeResendContact(strapi, existing.email);
      }

      return result;
    }

    if (context.action === 'update') {
      const documentId =
        'documentId' in context.params ? context.params.documentId : undefined;
      const previous = documentId
        ? await strapi.documents(NEWSLETTER_UID).findOne({
            documentId,
            fields: ['email', 'active'],
          })
        : null;

      const result = await next();
      const updated = result as { active?: boolean; email?: string } | null;

      if (previous?.active !== false && updated?.active === false) {
        const emails = new Set(
          [previous?.email, updated.email].filter(
            (value): value is string => Boolean(value)
          )
        );
        await Promise.all(
          Array.from(emails, (email) => unsubscribeResendContact(strapi, email))
        );
      }

      return result;
    }

    return next();
  });
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
