// Client for the public API. Copy this file into the storefront unchanged.
export async function api(path, body) {
  const json = JSON.stringify(body);
  // CloudFront OAC requires the payload hash for POST requests to a Lambda Function URL.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  const hash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const post = () =>
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-amz-content-sha256': hash },
      body: json,
      credentials: 'same-origin',
    });

  let response = await post();
  // 202 means WAF wants a browser token.
  if (response.status === 202) {
    await solveChallenge();
    response = await post();
  }
  const data = await response.json().catch(() => ({}));
  if (response.status !== 200) {
    throw Object.assign(new Error(data.error ?? `http_${response.status}`), { status: response.status, details: data.details });
  }
  return data;
}

/** Loads the challenge page in a hidden frame and waits until WAF lets it through. */
function solveChallenge() {
  return new Promise((resolve, reject) => {
    const frame = Object.assign(document.createElement('iframe'), { hidden: true, src: `/waf/challenge.html?t=${Date.now()}` });
    const finish = (done) => {
      clearInterval(poll);
      clearTimeout(timeout);
      frame.remove();
      done();
    };
    const poll = setInterval(() => {
      if (frame.contentDocument?.title === 'waf-ok') finish(resolve);
    }, 100);
    const timeout = setTimeout(() => finish(() => reject(new Error('challenge_failed'))), 30_000);
    document.body.append(frame);
  });
}
