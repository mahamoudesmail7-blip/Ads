// socialCrypto.js — AES-256-GCM for the AI Social Media (Page publishing) tokens.
// SEPARATE from metaCrypto.js (the ads token): the key is derived with HKDF from the same master secret under its own
// context string, so a ciphertext made here can never be opened by the ads code path (and vice versa), and the ads
// token / its key / its ciphertext format are untouched. Nothing outside this file handles a raw social token except to
// encrypt it right away or to decrypt it for one server-side Graph call; no route ever returns one.
import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const CONTEXT = 'ai-social-media/page-publishing/v1';
const PREFIX = 'sp1:'; // marks the format; metaCrypto ciphertexts have no such prefix

function getKey() {
  const hex = process.env.SOCIAL_TOKEN_ENCRYPTION_KEY || process.env.META_TOKEN_ENCRYPTION_KEY;
  if (!hex) throw new Error('META_TOKEN_ENCRYPTION_KEY مش متظبط — لازم قيمة hex بطول 32 بايت (64 حرف) في الـ .env.');
  const master = Buffer.from(String(hex).trim(), 'hex');
  if (master.length !== 32) throw new Error('مفتاح التشفير لازم يكون 32 بايت (64 حرف hex) بالظبط.');
  return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), CONTEXT, 32));
}

/** @param {string} plaintext @returns {string} "sp1:" + base64(iv|tag|ciphertext) */
export function encryptSocial(plaintext) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
}

/** @param {string} packed what encryptSocial produced @returns {string} plaintext (throws if tampered / wrong key / not a social ciphertext) */
export function decryptSocial(packed) {
  if (typeof packed !== 'string' || !packed.startsWith(PREFIX)) throw new Error('صيغة توكن النشر غير صحيحة.');
  const key = getKey();
  const buf = Buffer.from(packed.slice(PREFIX.length), 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
}

export const last4 = (v) => (String(v || '').length > 8 ? String(v).slice(-4) : '');
