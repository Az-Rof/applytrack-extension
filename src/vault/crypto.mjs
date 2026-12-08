const encoder = new TextEncoder();
const decoder = new TextDecoder();
const rounds = 600_000;

function random(size) {
  return crypto.getRandomValues(new Uint8Array(size));
}

function bytes(value, size) {
  if (typeof value !== "string") throw new Error("Invalid encrypted data.");
  const decoded = atob(value);
  if (size !== undefined && decoded.length !== size) {
    throw new Error("Invalid encrypted data.");
  }
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function base64(value) {
  const chunks = [];
  for (let offset = 0; offset < value.length; offset += 8192) {
    chunks.push(String.fromCharCode(...value.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(""));
}

export function recoveryCode() {
  const hex = Array.from(random(16), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.match(/.{4}/g).join("-").toUpperCase();
}

export function normalizeCode(code) {
  const normalized = String(code ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!/^[0-9A-F]{32}$/.test(normalized)) throw new Error("Enter your complete recovery code.");
  return normalized;
}

export function requirePassphrase(value) {
  if (typeof value !== "string" || value.length < 12 || value.length > 256) {
    throw new Error("Use a passphrase between 12 and 256 characters.");
  }
  return value;
}

export function requireVaultPassword(value) {
  if (typeof value !== "string" || value.length < 8 || value.length > 256) {
    throw new Error("Use a password between 8 and 256 characters.");
  }
  return value;
}

export function newDataKey() {
  return random(32);
}

async function derivedKey(secret, salt) {
  if (typeof secret !== "string" || !secret.length || secret.length > 256) {
    throw new Error("Enter a valid passphrase.");
  }
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function seal(key, value, purpose) {
  const iv = random(12);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(purpose) }, key, value,
  );
  return { iv: base64(iv), ciphertext: base64(new Uint8Array(encrypted)) };
}

function open(key, envelope, purpose) {
  const iv = bytes(envelope.iv, 12);
  return crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(purpose) }, key, bytes(envelope.ciphertext),
  );
}

export async function protect(secret, value, purpose) {
  const salt = random(16);
  const key = await derivedKey(secret, salt);
  return { salt: base64(salt), ...await seal(key, value, purpose) };
}

export async function unprotect(secret, envelope, purpose) {
  const key = await derivedKey(secret, bytes(envelope.salt, 16));
  return new Uint8Array(await open(key, envelope, purpose));
}

function importDataKey(rawKey) {
  return crypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptVault(rawKey, data) {
  return seal(await importDataKey(rawKey), encoder.encode(JSON.stringify(data)), "applytrack-vault-v1");
}

export async function decryptVault(rawKey, envelope) {
  const plaintext = await open(await importDataKey(rawKey), envelope, "applytrack-vault-v1");
  return JSON.parse(decoder.decode(plaintext));
}

export async function createBackup(passphrase, data) {
  return {
    format: "applytrack-backup",
    version: 1,
    payload: await protect(
      requirePassphrase(passphrase), encoder.encode(JSON.stringify(data)), "applytrack-backup-v1",
    ),
  };
}

export async function openBackup(passphrase, backup) {
  if (backup?.format !== "applytrack-backup" || backup.version !== 1) {
    throw new Error("This backup format is unsupported.");
  }
  try {
    return JSON.parse(decoder.decode(await unprotect(passphrase, backup.payload, "applytrack-backup-v1")));
  } catch {
    throw new Error("The backup passphrase is incorrect or the file is damaged.");
  }
}
