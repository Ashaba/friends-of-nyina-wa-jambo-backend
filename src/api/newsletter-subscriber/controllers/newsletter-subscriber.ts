import { factories } from '@strapi/strapi';
import {
  SubmissionError,
  normalizeEmail,
  requireText,
  stringList,
  trimmedText,
} from '../../../utils/form-submission';
import { verifyConfirmationToken } from '../../../utils/newsletter-token';

const UID = 'api::newsletter-subscriber.newsletter-subscriber';

export default factories.createCoreController(UID, ({ strapi }) => ({
  /**
   * Public subscribe endpoint (double opt-in).
   *
   * New and unconfirmed addresses are stored inactive until the recipient
   * clicks the signed confirmation link, preventing fake or third-party emails
   * from entering the Resend broadcast list.
   */
  async create(ctx) {
    const body = ctx.request.body as { data?: Record<string, unknown> } | undefined;
    const payload = body?.data ?? {};

    let subscriber: {
      firstName: string;
      lastName?: string;
      email: string;
      preferences: string[];
    };

    try {
      const email = normalizeEmail(payload.email);
      if (!email) throw new SubmissionError('An email address is required.');

      subscriber = {
        firstName: requireText(payload.firstName, 80, 'A first name'),
        lastName: trimmedText(payload.lastName, 80),
        email,
        preferences: stringList(payload.preferences, 12, 120),
      };
    } catch (error) {
      if (error instanceof SubmissionError) return ctx.badRequest(error.message);
      throw error;
    }

    const existing = await strapi
      .documents(UID)
      .findFirst({ filters: { email: subscriber.email } });

    const alreadyActiveAndConfirmed =
      existing?.active === true &&
      (existing?.confirmed === true || existing?.confirmed == null);

    if (existing && alreadyActiveAndConfirmed) {
      await strapi
        .documents(UID)
        .update({ documentId: existing.documentId, data: subscriber });

      await strapi.service(UID).syncContact(subscriber, true);
    } else if (existing) {
      await strapi.documents(UID).update({
        documentId: existing.documentId,
        data: { ...subscriber, active: false, confirmed: false },
      });

      await strapi
        .service(UID)
        .sendConfirmation(
          existing.documentId,
          subscriber.firstName,
          subscriber.email
        );
    } else {
      const created = await strapi.documents(UID).create({
        data: { ...subscriber, active: false, confirmed: false },
      });

      await strapi
        .service(UID)
        .sendConfirmation(
          created.documentId,
          subscriber.firstName,
          subscriber.email
        );
    }

    ctx.body = { data: { subscribed: true } };
  },

  /**
   * Completes double opt-in using a signed token from the confirmation email.
   */
  async confirm(ctx) {
    const body = ctx.request.body as
      | { data?: { token?: unknown }; token?: unknown }
      | undefined;
    const rawToken = body?.data?.token ?? body?.token;
    const verified = verifyConfirmationToken(rawToken);

    if (!verified) {
      return ctx.badRequest('This confirmation link is invalid or has expired.');
    }

    const existing = await strapi.documents(UID).findOne({
      documentId: verified.documentId,
    });

    if (!existing || existing.email !== verified.email) {
      return ctx.badRequest('This confirmation link is invalid or has expired.');
    }

    if (existing.confirmed && existing.active) {
      ctx.body = { data: { confirmed: true, alreadyConfirmed: true } };
      return;
    }

    await strapi.documents(UID).update({
      documentId: existing.documentId,
      data: { email: verified.email, confirmed: true, active: true },
    });

    await Promise.all([
      strapi.service(UID).welcome(existing.firstName, existing.email),
      strapi.service(UID).syncContact(
        {
          email: existing.email,
          firstName: existing.firstName,
          lastName: existing.lastName ?? undefined,
        },
        false
      ),
    ]);

    ctx.body = { data: { confirmed: true, alreadyConfirmed: false } };
  },
}));
