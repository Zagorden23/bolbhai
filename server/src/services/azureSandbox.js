import { exec } from 'node:child_process';
import { AZURE, isProd } from '../config.js';
import { signAssertion } from './cloudIdentity.js';

// Small client for Azure Container Apps Sandboxes: isolated cloud computers that start in seconds.
// Field names are the service's own (autoSuspendPolicy, deleteIntervalInSeconds…). It silently ignores the
// names its documentation and SDK use for the same settings, so check the reply when you change one.
const API_VERSION = '2026-09-01-preview';
const SCOPE = 'https://management.azuredevcompute.io/.default';
// Failures where the request never left this machine, so trying again cannot do the work twice.
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']);

export const azureConfigured = () => Boolean(AZURE.group && AZURE.endpoint && (AZURE.clientId || AZURE.useCli));

let cached = { value: '', expires: 0 };
let asking = null;

async function requestToken() {
  if (AZURE.useCli && !isProd) {
    // Developer machines only: borrow the signed-in Azure CLI.
    const out = await new Promise((resolve, reject) => {
      exec(`az account get-access-token --scope ${SCOPE} -o json`, { windowsHide: true }, (err, stdout) =>
        err ? reject(new Error('Azure CLI sign-in is not available.')) : resolve(stdout),
      );
    });
    const { accessToken, expires_on: expiresOn } = JSON.parse(out);
    return { value: accessToken, expires: Number(expiresOn) * 1000 };
  }
  const res = await fetch(`https://login.microsoftonline.com/${AZURE.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: AZURE.clientId,
      scope: SCOPE,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await signAssertion(),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Azure did not accept BolBhai's identity (${String(data.error_description || res.status).split(/\r?\n/)[0].slice(0, 200)}).`);
  }
  return { value: data.access_token, expires: Date.now() + data.expires_in * 1000 };
}

async function accessToken() {
  if (cached.expires - Date.now() > 120_000) return cached.value;
  asking ||= requestToken().finally(() => {
    asking = null;
  });
  cached = await asking;
  return cached.value;
}

export class AzureError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function azure(method, path, body, { timeoutMs = 30_000, tries = 3 } = {}) {
  const url = `${AZURE.endpoint}${AZURE.group}${path}${path.includes('?') ? '&' : '?'}api-version=${API_VERSION}`;
  const token = await accessToken();
  // Doing these twice changes nothing (Azure answers 409 to a second stop or resume), so a dropped connection is tried again.
  const repeatable = method !== 'POST' || /\/(stop|resume)$/.test(path);
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (!res.ok) throw new AzureError(res.status, `Azure answered ${res.status}: ${text.slice(0, 300)}`);
      return text ? JSON.parse(text) : {};
    } catch (err) {
      if (err instanceof AzureError || attempt >= tries || !(NOT_SENT.has(err.cause?.code) || (repeatable && err.cause))) throw err;
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
}

/** Runs a program (no shell, so arguments need no quoting) and returns what it printed. */
export async function runIn(id, command, args = [], { user = 'bolbhai', timeoutMs } = {}) {
  const r = await azure('POST', `/sandboxes/${id}/executeCommand`, { command, args, user }, { timeoutMs });
  if (r.exitCode !== 0) throw new Error(`The cloud computer could not run ${command}: ${String(r.stderr || r.stdout).slice(-300)}`);
  return String(r.stdout || '').trim();
}
