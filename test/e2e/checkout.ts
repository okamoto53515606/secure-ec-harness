import assert from 'node:assert/strict';
import type { Frame, Page } from 'playwright';

async function checkoutForm(page: Page): Promise<Frame> {
  for (let i = 0; i < 45; i++) {
    for (const frame of page.frames()) {
      if (await frame.locator('#payment-numberInput').count().catch(() => 0)) return frame;
    }
    await page.waitForTimeout(1000);
  }
  throw new Error('timed out waiting for the checkout form');
}

/** Buys through the fixture storefront and Stripe Checkout with a test card; returns the order number. */
export async function placeOrder(page: Page, site: string, sku = 'E2E-TEE', qty = 2): Promise<string> {
  await page.goto(`${site}/cart.html?lang=en`);
  await page.locator(`input[name="${sku}"]`).fill(String(qty));
  await page.locator('#destination').selectOption('JP:jpy');
  await page.getByRole('button', { name: 'Checkout' }).click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 30_000 });

  // Checkout renders its form inside a Stripe Elements frame.
  const form = await checkoutForm(page);
  await form.locator('#linkAuthentication-emailInput').fill('success@simulator.amazonses.com');
  await form.locator('#shippingAddress-nameInput').fill('Test Buyer');
  // The server allows only the chosen destination, so the country field is locked.
  assert.equal(await form.locator('#shippingAddress-countryInput').isDisabled(), true);
  await form.locator('#shippingAddress-postalCodeInput').fill('100-0001');
  await form.locator('#shippingAddress-administrativeAreaInput').selectOption({ index: 13 });
  await form.locator('#shippingAddress-localityInput').fill('千代田区');
  await form.locator('#shippingAddress-addressLine1Input').fill('千代田1-1');
  await form.locator('#shippingAddress-phoneInput').fill('09012345678');
  await form.locator('#payment-numberInput').fill('4242424242424242');
  await form.locator('#payment-expiryInput').fill('12 / 34');
  await form.locator('#payment-cvcInput').fill('123');
  const linkOptIn = form.locator('#payment-linkOptInInput');
  if (await linkOptIn.isChecked().catch(() => false)) await linkOptIn.uncheck({ force: true });
  await form.locator('[data-testid="payment-form-submit-button"], [data-testid="hosted-payment-submit-button"]').click();
  await page.waitForURL(/thanks\.html/, { timeout: 60_000 });
  return new URL(page.url()).searchParams.get('order')!;
}
