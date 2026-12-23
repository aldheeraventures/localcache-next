const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 26;
const CODE_PREFIX = 'LC-';
const WRAP_AAD = new TextEncoder().encode('LocalCache Next install identity wrapper v1');

function bytesToBigInt(bytes) {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  return value;
}

function bigIntToBytes(value, length = 16) {
  const bytes = new Uint8Array(length);
  for (let index = length - 1; index >= 0; index -= 1) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  if (value !== 0n) throw new Error('Install Code contains an invalid secret length.');
  return bytes;
}

function crc16Ccitt(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) : (crc << 1);
      crc &= 0xffff;
    }
  }
  return crc.toString(16).padStart(4, '0').toUpperCase();
}

function encodeSecret(secretBytes) {
  if (!(secretBytes instanceof Uint8Array) || secretBytes.length !== 16) {
    throw new Error('Install Code generation requires 128 bits of secure random data.');
  }
  let value = bytesToBigInt(secretBytes);
  const digits = Array(CODE_LENGTH).fill('0');
  for (let index = CODE_LENGTH - 1; index >= 0; index -= 1) {
    digits[index] = CODE_ALPHABET[Number(value & 31n)];
    value >>= 5n;
  }
  return `${CODE_PREFIX}${digits.join('')}-${crc16Ccitt(secretBytes)}`;
}

export function generateInstallCode(cryptoProvider = globalThis.crypto) {
  if (!cryptoProvider?.getRandomValues || !cryptoProvider?.subtle) {
    throw new Error('Secure random generation is unavailable in this browser.');
  }
  const secret = cryptoProvider.getRandomValues(new Uint8Array(16));
  return encodeSecret(secret);
}

export function parseInstallCode(input) {
  if (typeof input !== 'string' || input.length > 80) {
    throw new Error('Enter a valid LocalCache Install Code.');
  }
  let normalized = input.toUpperCase().replace(/[\s-]/g, '');
  if (normalized.startsWith('LOCALCACHE')) normalized = normalized.slice('LOCALCACHE'.length);
  else if (normalized.startsWith('LC')) normalized = normalized.slice(2);

  if (normalized.length !== CODE_LENGTH + 4) throw new Error('The Install Code length is invalid.');
  const digits = normalized.slice(0, CODE_LENGTH);
  const checksum = normalized.slice(CODE_LENGTH);
  if (![...digits].every((character) => CODE_ALPHABET.includes(character)) || !/^[0-9A-F]{4}$/.test(checksum)) {
    throw new Error('The Install Code contains an unsupported character.');
  }

  let value = 0n;
  for (const character of digits) value = (value << 5n) | BigInt(CODE_ALPHABET.indexOf(character));
  if (value >= (1n << 128n)) throw new Error('The Install Code is outside its valid range.');
  const secret = bigIntToBytes(value);
  if (crc16Ccitt(secret) !== checksum) throw new Error('The Install Code checksum does not match. Check for typing errors.');
  return secret;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value, maxBytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > Math.ceil(maxBytes * 4 / 3) + 4) {
    throw new Error('The encrypted backup contains invalid encoded data.');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
  let binary;
  try { binary = atob(padded); }
  catch { throw new Error('The encrypted backup contains invalid encoded data.'); }
  if (binary.length > maxBytes) throw new Error('The encrypted backup exceeds the allowed size.');
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function deriveBackupKey(secretBytes, salt, cryptoProvider) {
  const material = await cryptoProvider.subtle.importKey('raw', secretBytes, 'HKDF', false, ['deriveKey']);
  return cryptoProvider.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: new TextEncoder().encode('LocalCache Next encrypted profile backup v1')
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export const ENCRYPTED_BACKUP_FORMAT = 'localcache-next-encrypted-backup';
export const ENCRYPTED_BACKUP_VERSION = 1;
export const ENCRYPTED_BACKUP_MAX_BYTES = 12 * 1024 * 1024;
const MAX_PLAINTEXT_BACKUP_BYTES = 8 * 1024 * 1024;

function encryptedHeader({ salt, nonce, exportedAt }) {
  return {
    format: ENCRYPTED_BACKUP_FORMAT,
    formatVersion: ENCRYPTED_BACKUP_VERSION,
    cipher: 'AES-256-GCM',
    kdf: 'HKDF-SHA-256',
    salt: bytesToBase64Url(salt),
    nonce: bytesToBase64Url(nonce),
    exportedAt
  };
}

function jsonBytes(value) {
  let serialized;
  try { serialized = JSON.stringify(value); }
  catch { throw new Error('The LocalCache profile could not be serialized.'); }
  if (typeof serialized !== 'string') throw new Error('The LocalCache profile could not be serialized.');
  const bytes = new TextEncoder().encode(serialized);
  if (bytes.length > MAX_PLAINTEXT_BACKUP_BYTES) throw new Error('The LocalCache profile exceeds the 8 MB backup limit.');
  return bytes;
}

export async function createEncryptedBackupEnvelope(backup, installCode, {
  cryptoProvider = globalThis.crypto,
  exportedAt = new Date().toISOString()
} = {}) {
  if (!cryptoProvider?.subtle || !cryptoProvider?.getRandomValues) throw new Error('Browser encryption is unavailable.');
  const secretBytes = parseInstallCode(installCode);
  const plaintext = jsonBytes(backup);
  const salt = cryptoProvider.getRandomValues(new Uint8Array(16));
  const nonce = cryptoProvider.getRandomValues(new Uint8Array(12));
  const header = encryptedHeader({ salt, nonce, exportedAt });
  const key = await deriveBackupKey(secretBytes, salt, cryptoProvider);
  const ciphertext = await cryptoProvider.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(JSON.stringify(header)), tagLength: 128 },
    key,
    plaintext
  );
  const envelope = { ...header, ciphertext: bytesToBase64Url(new Uint8Array(ciphertext)) };
  if (new TextEncoder().encode(JSON.stringify(envelope)).byteLength > ENCRYPTED_BACKUP_MAX_BYTES) throw new Error('The encrypted backup exceeds the 12 MB file limit.');
  return envelope;
}

export async function decryptEncryptedBackupEnvelope(envelope, installCode, {
  cryptoProvider = globalThis.crypto
} = {}) {
  if (!cryptoProvider?.subtle) throw new Error('Browser encryption is unavailable.');
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('This is not an encrypted LocalCache backup.');
  const allowed = ['format', 'formatVersion', 'cipher', 'kdf', 'salt', 'nonce', 'exportedAt', 'ciphertext'];
  if (Object.keys(envelope).some((key) => !allowed.includes(key)) || allowed.some((key) => !(key in envelope))) {
    throw new Error('The encrypted backup header is incomplete or contains unsupported fields.');
  }
  if (envelope.format !== ENCRYPTED_BACKUP_FORMAT || envelope.formatVersion !== ENCRYPTED_BACKUP_VERSION) {
    throw new Error(`Unsupported encrypted LocalCache backup format version: ${String(envelope.formatVersion)}.`);
  }
  if (envelope.cipher !== 'AES-256-GCM' || envelope.kdf !== 'HKDF-SHA-256') {
    throw new Error('The encrypted backup uses an unsupported encryption format.');
  }
  if (typeof envelope.exportedAt !== 'string' || !Number.isFinite(Date.parse(envelope.exportedAt))) {
    throw new Error('The encrypted backup date is invalid.');
  }
  let serialized;
  try { serialized = JSON.stringify(envelope); }
  catch { throw new Error('The encrypted backup is not valid JSON data.'); }
  if (new TextEncoder().encode(serialized).length > ENCRYPTED_BACKUP_MAX_BYTES) throw new Error('The encrypted backup exceeds the 12 MB file limit.');

  const salt = base64UrlToBytes(envelope.salt, 16);
  const nonce = base64UrlToBytes(envelope.nonce, 12);
  const ciphertext = base64UrlToBytes(envelope.ciphertext, MAX_PLAINTEXT_BACKUP_BYTES + 16);
  if (salt.length !== 16 || nonce.length !== 12 || ciphertext.length < 17) {
    throw new Error('The encrypted backup contains invalid cryptographic parameters.');
  }
  const secretBytes = parseInstallCode(installCode);
  const key = await deriveBackupKey(secretBytes, salt, cryptoProvider);
  const header = {
    format: envelope.format,
    formatVersion: envelope.formatVersion,
    cipher: envelope.cipher,
    kdf: envelope.kdf,
    salt: envelope.salt,
    nonce: envelope.nonce,
    exportedAt: envelope.exportedAt
  };
  let plaintext;
  try {
    plaintext = await cryptoProvider.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(JSON.stringify(header)), tagLength: 128 },
      key,
      ciphertext
    );
  } catch {
    throw new Error('The Install Code is incorrect, or the encrypted backup was changed or damaged. No data was restored.');
  }
  if (plaintext.byteLength > MAX_PLAINTEXT_BACKUP_BYTES) throw new Error('The decrypted profile exceeds the 8 MB limit.');
  try { return JSON.parse(new TextDecoder().decode(plaintext)); }
  catch { throw new Error('The decrypted profile is not valid LocalCache backup data.'); }
}

export function codeWrapPayload(code, cryptoProvider = globalThis.crypto) {
  return new TextEncoder().encode(code);
}

export function getInstallIdentityWrapAad() {
  return new Uint8Array(WRAP_AAD);
}

export function encodeBase64Url(bytes) {
  return bytesToBase64Url(bytes);
}

export function decodeBase64Url(value, maxBytes) {
  return base64UrlToBytes(value, maxBytes);
}
