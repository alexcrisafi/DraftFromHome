// Encryption of the webhook token at rest (design: Collegare il canale del
// gruppo, WARNING; D-044). AES-GCM 256 with a random 12-byte IV. Stored as
// `v1.<b64url iv>.<b64url ciphertext>`. The additional data
// `${groupId}:${webhookId}` binds the token to its group and webhook, so a
// value copied to another row does not decrypt.
import { base64Url } from "../auth/tokens";

const VERSION = "v1";
const IV_BYTES = 12;
const STORED_PATTERN = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;

export type WebhookTokenContext = { groupId: string; webhookId: string };

function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function importKey(
  rawKey: Uint8Array,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new Uint8Array(rawKey),
    { name: "AES-GCM" },
    false,
    [usage],
  );
}

function additionalData(context: WebhookTokenContext): Uint8Array {
  return new TextEncoder().encode(`${context.groupId}:${context.webhookId}`);
}

// `rawKey` is the 32-byte key from readWebhookKey (config.ts).
export async function encryptWebhookToken(
  rawKey: Uint8Array,
  token: string,
  context: WebhookTokenContext,
): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: additionalData(context) },
    await importKey(rawKey, "encrypt"),
    new TextEncoder().encode(token),
  );
  return `${VERSION}.${base64Url(iv)}.${base64Url(new Uint8Array(ciphertext))}`;
}

// Rejects when the value is malformed or the key or context do not match.
export async function decryptWebhookToken(
  rawKey: Uint8Array,
  stored: string,
  context: WebhookTokenContext,
): Promise<string> {
  const match = STORED_PATTERN.exec(stored);
  if (match?.[1] === undefined || match[2] === undefined) {
    throw new Error("Malformed webhook token");
  }
  const iv = base64UrlToBytes(match[1]);
  if (iv.byteLength !== IV_BYTES) {
    throw new Error("Malformed webhook token");
  }
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: additionalData(context) },
    await importKey(rawKey, "decrypt"),
    base64UrlToBytes(match[2]),
  );
  return new TextDecoder().decode(plain);
}
