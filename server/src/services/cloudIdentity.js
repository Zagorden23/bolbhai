import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { APP_URL, AZURE, JWT_SECRET } from '../config.js';

// BolBhai proves who it is to Azure without a stored password: it signs a short note with its own key, and
// Azure checks that note against the public key published at <APP_URL>/.well-known/openid-configuration.
// The private key is made here on first use and kept in the database, encrypted with JWT_SECRET.
const KEY_ID = 'cloud-signing-key';
const keySchema = new mongoose.Schema({ _id: String, sealed: String, publicPem: String, kid: String }, { timestamps: true });
export const ServerKey = mongoose.models.ServerKey || mongoose.model('ServerKey', keySchema);

const secret = () => crypto.createHash('sha256').update(`cloud-identity:${JWT_SECRET}`).digest();

export function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', secret(), iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final(), c.getAuthTag()]).toString('base64');
}

export function unseal(sealed) {
  const raw = Buffer.from(sealed, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', secret(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(-16));
  return Buffer.concat([d.update(raw.subarray(12, -16)), d.final()]).toString('utf8');
}

let loaded = null;

async function loadKey() {
  const saved = await ServerKey.findById(KEY_ID).lean();
  if (saved) {
    try {
      return { kid: saved.kid, publicPem: saved.publicPem, privatePem: unseal(saved.sealed) };
    } catch {
      /* JWT_SECRET changed: that key is unreadable now, so make a new one below */
    }
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const kid = crypto.createHash('sha256').update(publicPem).digest('base64url').slice(0, 24);
  await ServerKey.updateOne({ _id: KEY_ID }, { $set: { sealed: seal(privatePem), publicPem, kid } }, { upsert: true });
  return { kid, publicPem, privatePem };
}

function signingKey() {
  loaded ||= loadKey().catch((err) => {
    loaded = null;
    throw err;
  });
  return loaded;
}

export async function signAssertion() {
  const { kid, privatePem } = await signingKey();
  return jwt.sign({}, privatePem, {
    algorithm: 'RS256',
    keyid: kid,
    issuer: APP_URL,
    subject: AZURE.subject,
    audience: 'api://AzureADTokenExchange',
    expiresIn: '5m',
    jwtid: crypto.randomUUID(),
  });
}

export const openIdConfiguration = () => ({
  issuer: APP_URL,
  jwks_uri: `${APP_URL}/.well-known/jwks.json`,
  response_types_supported: ['id_token'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['RS256'],
});

export async function publicKeys() {
  const { kid, publicPem } = await signingKey();
  return { keys: [{ ...crypto.createPublicKey(publicPem).export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] };
}
