import { api } from './api.js';

const locale = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'ja';
const catalog = await (await fetch('/data/catalog.json')).json();

for (const product of catalog.products) {
  const label = document.createElement('label');
  label.textContent = `${product.name[locale]} `;
  const input = Object.assign(document.createElement('input'), {
    type: 'number',
    min: 0,
    max: catalog.maxQtyPerItem,
    value: 0,
    name: product.sku,
    disabled: !product.inStock,
  });
  label.append(input);
  document.querySelector('#products').append(label);
}
for (const rate of catalog.shipping) {
  document.querySelector('#destination').add(new Option(`${rate.country} (${rate.currency})`, `${rate.country}:${rate.currency}`));
}

document.querySelector('#cart').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  button.disabled = true;
  const [country, currency] = document.querySelector('#destination').value.split(':');
  const items = [...document.querySelectorAll('#products input')]
    .map((i) => ({ sku: i.name, qty: Number(i.value) }))
    .filter((i) => i.qty > 0);
  try {
    const { checkoutUrl } = await api('/api/checkout', { country, currency, locale, items, requestId: crypto.randomUUID() });
    location.assign(checkoutUrl);
  } catch (error) {
    document.querySelector('#message').textContent = `Error: ${error.message}`;
    button.disabled = false;
  }
});
