import { factories } from '@strapi/strapi';
import { getEmailContext, sendEmail } from '../../../utils/email';
import {
  newsletterConfirmation,
  newsletterWelcome,
} from '../../../utils/email-templates';
import { createConfirmationToken } from '../../../utils/newsletter-token';
import {
  NewsletterContact,
  syncResendContact,
} from '../../../utils/resend';

const UID = 'api::newsletter-subscriber.newsletter-subscriber';

export default factories.createCoreService(UID, ({ strapi }) => ({
  /** Sends a double opt-in confirmation link to verify address ownership. */
  async sendConfirmation(
    documentId: string,
    firstName: string,
    email: string
  ): Promise<void> {
    const context = await getEmailContext(strapi);
    const token = createConfirmationToken(documentId, email);
    await sendEmail(
      strapi,
      newsletterConfirmation(context, firstName, email, token)
    );
  },

  /**
   * Greets a newly confirmed subscriber.
   */
  async welcome(firstName: string, email: string): Promise<void> {
    const context = await getEmailContext(strapi);
    await sendEmail(strapi, newsletterWelcome(context, firstName, email));
  },

  /** Syncs a confirmed subscriber to Resend Contacts (and optional Segment). */
  async syncContact(
    contact: NewsletterContact,
    isUpdate: boolean
  ): Promise<void> {
    await syncResendContact(strapi, contact, isUpdate);
  },
}));
