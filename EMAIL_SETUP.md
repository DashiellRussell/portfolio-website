# Contact form email setup (Resend)

The contact form posts to `/api/contact`, which sends two emails in one Resend batch
(both go or neither does):

1. **To you**: the enquiry, with reply-to set to the visitor, so hitting Reply answers them.
2. **To the visitor**: a short confirmation. It never quotes their message back (their
   address is unverified) and never shows your own address.

Your email address is not on the site anywhere; it only lives in the server env.

## Environment variables

Locally, copy `.env.example` to `.env.local` (git ignores it) and fill it in. In production, set the same three in the Vercel project settings:

```env
RESEND_API_KEY=re_xxxxxxxx        # Resend → API Keys, "Sending access" is enough
EMAIL_TO=you@example.com          # where enquiries land
EMAIL_FROM=hello@your-domain.com  # must be on a domain verified in Resend
```

`EMAIL_FROM` must be on a verified domain. Resend's shared `onboarding@resend.dev`
sender can only deliver to your own Resend account address, so the confirmation to
visitors would fail with it (and the batch fails as a whole).

## Testing

1. `npm run dev`, open the Contact section, fill in the form with an address you own.
2. You should get the enquiry at `EMAIL_TO` and the confirmation at the address you entered.
3. Failures are logged server-side as `contact: send failed`; Resend's dashboard → Emails
   shows each attempt.

## Abuse protection

`/api/contact` checks Origin, content type and body size, has a honeypot field, and
rate-limits per IP (5 per 10 min) and globally (30 per hour).
