import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { CheckoutRequest } from '@/lib/types';

if (!process.env.STRIPE_SECRET_KEY) {
  throw new Error('STRIPE_SECRET_KEY is not set in environment variables');
}

if (process.env.STRIPE_SECRET_KEY.startsWith('pk_')) {
  throw new Error('STRIPE_SECRET_KEY must be a secret key (sk_test_ or sk_live_), not a publishable key.');
}

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2026-01-28.clover',
});

const ONE_TIME_PRODUCT_KEYS = new Set([
  'enough-is-enough',
  'implementation-masters-program',
  'freelancer-detector-kit',
  'bundle',
  '7-ebooks-bundle',
]);

const PRODUCT_PRICE_ENV_MAP: Record<string, () => string | undefined> = {
  'enough-is-enough': () => process.env.NEXT_PUBLIC_STRIPE_PRODUCT_ENOUGH_IS_ENOUGH,
  'implementation-masters-program': () =>
    process.env.NEXT_PUBLIC_STRIPE_PRODUCT_IMPLEMENTATION_MASTERS,
  'freelancer-detector-kit': () =>
    process.env.NEXT_PUBLIC_STRIPE_PRODUCT_FREELANCER_DETECTOR_KIT,
  'bundle': () => 'price_1UlTAvRj6pma056aom9ZrAvw',
  '7-ebooks-bundle': () => 'price_1UlTAvRj6pma056aom9ZrAvw',
  'newsletter-monthly': () => process.env.NEXT_PUBLIC_STRIPE_MONTHLY_PRICE_ID,
  'newsletter-yearly': () => process.env.NEXT_PUBLIC_STRIPE_YEARLY_PRICE_ID,
};

export async function POST(request: NextRequest) {
  try {
    const body: CheckoutRequest = await request.json();
    const { email, priceId: clientPriceId, productKey } = body;

    const isKnownProductKey = Boolean(productKey && productKey in PRODUCT_PRICE_ENV_MAP);
    const priceId = isKnownProductKey
      ? PRODUCT_PRICE_ENV_MAP[productKey!]?.()
      : clientPriceId;

    if (!priceId) {
      return NextResponse.json(
        {
          error: isKnownProductKey
            ? `Price ID not configured for product: ${productKey}`
            : 'Missing required field: priceId',
        },
        { status: 400 }
      );
    }

    // Validate email format if provided
    if (email) {
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return NextResponse.json({ error: 'Invalid email format' }, { status: 400 });
      }
    }

    const origin = request.headers.get('origin') || 'https://www.seniorsstuck.com';

    const isOneTimeProduct = Boolean(productKey && ONE_TIME_PRODUCT_KEYS.has(productKey));
    let mode: Stripe.Checkout.SessionCreateParams.Mode = 'payment';
    try {
      const price = await stripe.prices.retrieve(priceId);
      if (isOneTimeProduct && price.type === 'recurring') {
        return NextResponse.json(
          {
            error: `Stripe price ${priceId} for "${productKey}" is configured as a recurring subscription instead of a one-time payment.`,
          },
          { status: 400 }
        );
      }
      mode = price.type === 'recurring' ? 'subscription' : 'payment';
    } catch (err) {
      console.warn('[checkout] Could not determine price type, fallback mode used');
    }

    const session = await stripe.checkout.sessions.create({
      mode,
      payment_method_types: ['card'],
      ...(email ? { customer_email: email } : {}),
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      success_url: `${origin}/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/#price`,
      metadata: {
        ...(email ? { email } : {}),
      },
    });

    console.log('[checkout] session created', { sessionId: session.id });

    return NextResponse.json({ sessionId: session.id, url: session.url });
  } catch (error: any) {
    console.error('[checkout] error:', error.message);
    return NextResponse.json(
      { error: error.message || 'Failed to create checkout session' },
      { status: 500 }
    );
  }
}
