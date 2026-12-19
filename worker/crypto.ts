// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Encryption, signing and random tokens, all from Web Crypto. Keys are derived from ENCRYPTION_KEY per
 * purpose, so one secret never serves two uses.
 */
import type { webcrypto } from "node:crypto";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Bytes as unpadded base64url. */
export function encodeBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Unpadded base64url back to bytes. */
export function decodeBase64Url(text: string): Uint8Array {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** A random, URL-safe token with `byteCount` bytes of entropy. */
export function createRandomToken(byteCount = 32): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(byteCount)));
}

/** SHA-256 of a string, base64url. */
export async function hashSha256(text: string): Promise<string> {
  return encodeBase64Url(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
}

const keyCache = new Map<string, Promise<webcrypto.CryptoKey>>();

/** A key for one purpose, derived from the secret. */
function deriveKey(secret: string, purpose: string, usage: "aes" | "hmac"): Promise<webcrypto.CryptoKey> {
  const cacheKey = `${purpose}:${usage}:${secret}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = (async () => {
      const raw = await crypto.subtle.digest("SHA-256", encoder.encode(`yt-mcp:${purpose}:${secret}`));
      return usage === "aes"
        ? crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"])
        : crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    })();
    keyCache.set(cacheKey, key);
  }
  return key;
}

/** AES-256-GCM. The result is base64url(iv || ciphertext). */
export async function encryptText(secret: string, plaintext: string): Promise<string> {
  const key = await deriveKey(secret, "data", "aes");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext)));
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return encodeBase64Url(out);
}

/** Reverses encryptText; throws when the data was changed or the key differs. */
export async function decryptText(secret: string, data: string): Promise<string> {
  const key = await deriveKey(secret, "data", "aes");
  const raw = decodeBase64Url(data);
  return decoder.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12) }, key, raw.subarray(12)));
}

/** encryptText for a JSON value. */
export async function encryptJson(secret: string, value: unknown): Promise<string> {
  return encryptText(secret, JSON.stringify(value));
}

/** decryptText for a JSON value. */
export async function decryptJson<T>(secret: string, data: string): Promise<T> {
  return JSON.parse(await decryptText(secret, data)) as T;
}

/** HMAC-SHA-256 of `payload` with the key for `purpose`, base64url. */
export async function signText(secret: string, purpose: string, payload: string): Promise<string> {
  const key = await deriveKey(secret, purpose, "hmac");
  return encodeBase64Url(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
}

/** Checks a signature from signText in constant time. */
export async function verifySignature(secret: string, purpose: string, payload: string, signature: string): Promise<boolean> {
  const key = await deriveKey(secret, purpose, "hmac");
  try {
    return await crypto.subtle.verify("HMAC", key, decodeBase64Url(signature), encoder.encode(payload));
  } catch {
    return false;
  }
}

/** A PKCE S256 challenge: base64url of the verifier's SHA-256 (RFC 7636), or hex for TikTok. */
export async function createPkceChallenge(verifier: string, encoding: "base64url" | "hex" = "base64url"): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
  return encoding === "hex" ? [...digest].map((b) => b.toString(16).padStart(2, "0")).join("") : encodeBase64Url(digest);
}
