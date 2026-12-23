import { decodeBase64Url, encodeBase64Url, generateInstallCode, getInstallIdentityWrapAad, parseInstallCode } from './install-code.js';

export const INSTALL_IDENTITY_STORAGE_KEY = 'localcache.next.installIdentity.v1';
const KEY_DATABASE_NAME = 'localcache-next-keyring';
const KEY_DATABASE_VERSION = 1;
const KEY_STORE_NAME = 'keys';
const WRAPPING_KEY_ID = 'install-code-wrap-key-v1';

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Secure key storage request failed.'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Secure key storage transaction failed.'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Secure key storage transaction was aborted.'));
  });
}

export class IndexedDbWrappingKeyRepository {
  constructor({ indexedDb = globalThis.indexedDB, cryptoProvider = globalThis.crypto } = {}) {
    this.indexedDb = indexedDb;
    this.cryptoProvider = cryptoProvider;
    this.opening = null;
  }

  async openDatabase() {
    if (!this.indexedDb?.open) throw new Error('This browser does not support the LocalCache secure key store.');
    if (!this.opening) {
      this.opening = new Promise((resolve, reject) => {
        const request = this.indexedDb.open(KEY_DATABASE_NAME, KEY_DATABASE_VERSION);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(KEY_STORE_NAME)) database.createObjectStore(KEY_STORE_NAME);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error('Could not open the LocalCache secure key store.'));
        request.onblocked = () => reject(new Error('The LocalCache secure key store is blocked by another browser operation.'));
      }).catch((error) => {
        this.opening = null;
        throw error;
      });
    }
    return this.opening;
  }

  async getOrCreateWrappingKey() {
    const database = await this.openDatabase();
    try {
      const readTransaction = database.transaction(KEY_STORE_NAME, 'readonly');
      const readDone = transactionDone(readTransaction);
      const existing = await requestResult(readTransaction.objectStore(KEY_STORE_NAME).get(WRAPPING_KEY_ID));
      await readDone;
      if (existing) {
        if (existing.type !== 'secret' || existing.extractable !== false || !existing.usages?.includes('decrypt') || !existing.usages?.includes('encrypt')) {
          throw new Error('The saved LocalCache secure key is invalid. Existing identity data was left unchanged.');
        }
        return existing;
      }

      const candidate = await this.cryptoProvider.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const writeTransaction = database.transaction(KEY_STORE_NAME, 'readwrite');
      const writeDone = transactionDone(writeTransaction);
      const store = writeTransaction.objectStore(KEY_STORE_NAME);
      const winner = await requestResult(store.get(WRAPPING_KEY_ID));
      if (winner) {
        await writeDone;
        return winner;
      }
      store.put(candidate, WRAPPING_KEY_ID);
      await writeDone;
      return candidate;
    } finally {
      database.close();
      this.opening = null;
    }
  }
}

export class InstallIdentityStore {
  constructor({ storageArea, keyRepository = new IndexedDbWrappingKeyRepository(), cryptoProvider = globalThis.crypto }) {
    if (!storageArea?.get || !storageArea?.set) throw new Error('LocalCache install identity requires extension storage.');
    this.storage = storageArea;
    this.keyRepository = keyRepository;
    this.cryptoProvider = cryptoProvider;
    this.queue = Promise.resolve();
  }

  serialize(operation) {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }

  async readRecord() {
    const result = await this.storage.get(INSTALL_IDENTITY_STORAGE_KEY);
    return result?.[INSTALL_IDENTITY_STORAGE_KEY] ?? null;
  }

  async wrapCode(code) {
    const wrappingKey = await this.keyRepository.getOrCreateWrappingKey();
    const nonce = this.cryptoProvider.getRandomValues(new Uint8Array(12));
    const plaintext = new TextEncoder().encode(code);
    const ciphertext = await this.cryptoProvider.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: getInstallIdentityWrapAad(), tagLength: 128 },
      wrappingKey,
      plaintext
    );
    return {
      version: 1,
      algorithm: 'AES-256-GCM',
      nonce: encodeBase64Url(nonce),
      ciphertext: encodeBase64Url(new Uint8Array(ciphertext))
    };
  }

  async unwrapCode(record) {
    if (!record || record.version !== 1 || record.algorithm !== 'AES-256-GCM'
      || Object.keys(record).some((key) => !['version', 'algorithm', 'nonce', 'ciphertext'].includes(key))) {
      throw new Error('The saved LocalCache install identity is invalid. Existing data was left unchanged.');
    }
    const nonce = decodeBase64Url(record.nonce, 12);
    const ciphertext = decodeBase64Url(record.ciphertext, 128);
    if (nonce.length !== 12 || ciphertext.length < 17) throw new Error('The saved LocalCache install identity is incomplete.');
    const wrappingKey = await this.keyRepository.getOrCreateWrappingKey();
    let plaintext;
    try {
      plaintext = await this.cryptoProvider.subtle.decrypt(
        { name: 'AES-GCM', iv: nonce, additionalData: getInstallIdentityWrapAad(), tagLength: 128 },
        wrappingKey,
        ciphertext
      );
    } catch {
      throw new Error('The LocalCache install identity could not be unlocked. Secure key storage may have been reset.');
    }
    const code = new TextDecoder().decode(plaintext);
    parseInstallCode(code);
    return code;
  }

  async get() {
    return this.serialize(async () => {
      const record = await this.readRecord();
      return record ? this.unwrapCode(record) : null;
    });
  }

  async getOrCreate() {
    return this.serialize(async () => {
      const existing = await this.readRecord();
      if (existing) return this.unwrapCode(existing);
      const code = generateInstallCode(this.cryptoProvider);
      const wrapped = await this.wrapCode(code);
      await this.storage.set({ [INSTALL_IDENTITY_STORAGE_KEY]: wrapped });
      return code;
    });
  }

  async set(code) {
    return this.serialize(async () => {
      parseInstallCode(code);
      const wrapped = await this.wrapCode(code);
      await this.storage.set({ [INSTALL_IDENTITY_STORAGE_KEY]: wrapped });
      return true;
    });
  }

  async clear() {
    return this.serialize(async () => {
      if (typeof this.storage.remove !== 'function') {
        throw new Error('The saved LocalCache install identity could not be rolled back safely.');
      }
      await this.storage.remove(INSTALL_IDENTITY_STORAGE_KEY);
      return true;
    });
  }
}
