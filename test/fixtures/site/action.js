import { api } from './api.js';

const token = location.hash.slice(1);
const message = document.querySelector('#message');
const form = document.querySelector('#action');

try {
  // Opening the link only shows the order; nothing changes until the button is pressed.
  const order = await api('/api/action/lookup', { token });
  message.textContent = `${order.type} ${order.orderNo} (${order.status})${order.actionable ? '' : ' - not available'}`;
  for (const item of order.items) {
    const li = document.createElement('li');
    li.textContent = `${item.name} x ${item.qty}`;
    document.querySelector('#items').append(li);
  }
  for (const code of order.reasonCodes) document.querySelector('#reason').add(new Option(code, code));
  form.hidden = !order.actionable;
} catch (error) {
  message.textContent = `Error: ${error.message}`;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  form.hidden = true;
  try {
    const result = await api('/api/action/execute', { token, reasonCode: document.querySelector('#reason').value });
    message.textContent = `Done: ${result.status}`;
  } catch (error) {
    message.textContent = `Error: ${error.message}`;
  }
});
