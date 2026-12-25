const bytes = (text) => new TextEncoder().encode(text);
const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

/** Finds the number that the server hid in a captcha (server/src/services/captcha.js) by trying them all. */
export async function solveCaptcha({ salt, expires, signature, challenge, rounds, max }) {
  const { subtle } = globalThis.crypto ?? {};
  if (!subtle) throw new Error('This browser cannot do the “I’m not a robot” check. Open BolBhai over https in a newer browser.');
  const matches = async (n) => {
    const key = await subtle.importKey('raw', bytes(String(n)), 'PBKDF2', false, ['deriveBits']);
    return hex(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations: rounds }, key, 256)) === challenge;
  };
  // Eight at a time: some browsers work on several cores.
  for (let from = 0; from < max; from += 8) {
    const found = (await Promise.all(Array.from({ length: 8 }, (_, i) => matches(from + i)))).indexOf(true);
    if (found >= 0) return { salt, expires, signature, n: from + found };
  }
  throw new Error('The “I’m not a robot” check failed. Please tick the box again.');
}
