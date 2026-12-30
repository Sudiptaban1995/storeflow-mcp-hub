import "dotenv/config";

let cachedToken = null;
let tokenExpiresAt = 0;
let pendingTokenPromise = null;

function getOrdsBaseUrl() {
  const raw = process.env.ORDS_BASE_URL;
  if (!raw || !raw.trim()) {
    throw new Error("Missing required environment variable: ORDS_BASE_URL");
  }
  return raw.trim().replace(/\/+$/, "");
}

async function getAccessToken() {
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;
  if (pendingTokenPromise) return pendingTokenPromise;

  const clientId = process.env.ORDS_CLIENT_ID;
  const clientSecret = process.env.ORDS_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Missing required environment variables: ORDS_CLIENT_ID / ORDS_CLIENT_SECRET");
  }

  pendingTokenPromise = (async () => {
    const base = getOrdsBaseUrl();
    const creds = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");

    const res = await fetch(`${base}/oauth/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${creds}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
      signal: AbortSignal.timeout(15000),
    });

    if (!res.ok) {
      const err = new Error(`OAuth token error ${res.status}: ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    cachedToken = data.access_token;
    tokenExpiresAt = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
    return cachedToken;
  })();

  try {
    return await pendingTokenPromise;
  } finally {
    pendingTokenPromise = null;
  }
}

export async function ordsRequest(path, { method = "GET", body } = {}) {
  const token = await getAccessToken();
  const base = getOrdsBaseUrl();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`ORDS ${method} ${path} failed (${res.status}): ${text}`);
    err.status = res.status;
    throw err;
  }
  if (res.status === 204) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}