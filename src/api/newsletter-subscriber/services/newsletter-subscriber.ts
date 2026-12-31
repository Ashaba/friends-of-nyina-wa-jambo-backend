import { factories } from '@strapi/strapi';
import { getEmailContext, sendEmail } from '../../../utils/email';
import { newsletterWelcome } from '../../../utils/email-templates';
import {
  NewsletterContact,
  syncResendContact,
} from '../../../utils/resend';

const UID = 'api::newsletter-subscriber.newsletter-subscriber';

export default factories.createCoreService(UID, ({ strapi }) => ({
  /**
   * Greets a new subscriber.
   *
   * Only ever called for an address that was not already on the list. Someone
   * updating their preferences has been greeted before, and re-greeting them
   * would read as a mistake as well as spending the monthly sending allowance
   * twice.
   */
  async welcome(firstName: string, email: string): Promise<void> {
    const context = await getEmailContext(strapi);
    await sendEmail(strapi, newsletterWelcome(context, firstName, email));
  },

  /** Syncs a subscriber to Resend Contacts (and optional Segment) when enabled. */
  async syncContact(
    contact: NewsletterContact,
    isUpdate: boolean
  ): Promise<void> {
    await syncResendContact(strapi, contact, isUpdate);
  },
}));
