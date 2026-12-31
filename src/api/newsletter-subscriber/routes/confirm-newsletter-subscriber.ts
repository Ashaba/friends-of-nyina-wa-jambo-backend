/**
 * Public confirmation endpoint for newsletter double opt-in.
 *
 * Authentication is carried by the HMAC-SHA256 signed token in the request
 * body rather than an API token, so clicking a confirmation link works without
 * requiring extra Strapi API token permissions.
 */
export default {
  routes: [
    {
      method: 'POST',
      path: '/newsletter-subscribers/confirm',
      handler: 'newsletter-subscriber.confirm',
      config: {
        auth: false,
      },
    },
  ],
};
