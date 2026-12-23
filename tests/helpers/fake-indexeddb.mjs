function clone(value) {
  if (value === undefined) return undefined;
  return structuredClone(value);
}

class FakeRequest {
  constructor() {
    this.result = undefined;
    this.error = null;
    this.onsuccess = null;
    this.onerror = null;
  }
}

class FakeIndex {
  constructor(store, keyPath) {
    this.store = store;
    this.keyPath = keyPath;
  }

  getAll(query) {
    return this.store.transaction.request(() => [...this.store.records.values()]
      .filter((record) => record?.[this.keyPath] === query).map(clone));
  }

  getAllKeys(query) {
    return this.store.transaction.request(() => [...this.store.records.entries()]
      .filter(([, record]) => record?.[this.keyPath] === query).map(([key]) => key));
  }
}

class FakeObjectStore {
  constructor(transaction, name, definition) {
    this.transaction = transaction;
    this.name = name;
    this.definition = definition;
    this.records = definition.records;
  }

  createIndex(name, keyPath) {
    this.definition.indexes.set(name, keyPath);
    return this.index(name);
  }

  index(name) {
    const keyPath = this.definition.indexes.get(name);
    if (!keyPath) throw new Error(`Unknown fake IndexedDB index: ${name}`);
    return new FakeIndex(this, keyPath);
  }

  keyFor(value, explicitKey) {
    if (explicitKey !== undefined) return explicitKey;
    const keyPath = this.definition.keyPath;
    const key = keyPath ? value?.[keyPath] : undefined;
    if (key === undefined) throw new Error(`Missing fake IndexedDB key for ${this.name}`);
    return key;
  }

  get(key) { return this.transaction.request(() => clone(this.records.get(key))); }
  getAll() { return this.transaction.request(() => [...this.records.values()].map(clone)); }
  getAllKeys() { return this.transaction.request(() => [...this.records.keys()]); }
  add(value, key) {
    return this.transaction.request(() => {
      const resolved = this.keyFor(value, key);
      if (this.records.has(resolved)) throw new Error('ConstraintError');
      this.records.set(resolved, clone(value));
      return resolved;
    });
  }
  put(value, key) {
    return this.transaction.request(() => {
      const resolved = this.keyFor(value, key);
      this.records.set(resolved, clone(value));
      return resolved;
    });
  }
  delete(key) { return this.transaction.request(() => this.records.delete(key)); }
}

class FakeTransaction {
  constructor(database, names, mode) {
    this.database = database;
    this.names = Array.isArray(names) ? names : [names];
    this.mode = mode;
    this.pending = 0;
    this.aborted = false;
    this.finished = false;
    this.oncomplete = null;
    this.onerror = null;
    this.onabort = null;
  }

  objectStore(name) {
    if (!this.names.includes(name)) throw new Error(`Store ${name} is outside this transaction.`);
    const definition = this.database.stores.get(name);
    if (!definition) throw new Error(`Unknown fake IndexedDB store: ${name}`);
    return new FakeObjectStore(this, name, definition);
  }

  request(operation) {
    const request = new FakeRequest();
    this.pending += 1;
    setTimeout(() => {
      if (this.aborted) {
        this.pending = Math.max(0, this.pending - 1);
        this.finishAbort();
        return;
      }
      try {
        request.result = operation();
        request.onsuccess?.();
      } catch (error) {
        request.error = error;
        request.onerror?.();
        this.aborted = true;
      }
      this.pending = Math.max(0, this.pending - 1);
      this.scheduleFinish();
    }, 0);
    return request;
  }

  scheduleFinish() {
    setTimeout(() => {
      if (this.finished || this.pending > 0) return;
      if (this.aborted) this.finishAbort();
      else {
        this.finished = true;
        this.oncomplete?.();
      }
    }, 0);
  }

  abort() {
    this.aborted = true;
    this.finishAbort();
  }

  finishAbort() {
    if (this.finished) return;
    this.finished = true;
    this.onabort?.();
  }
}

class FakeDatabase {
  constructor(name, version, record) {
    this.name = name;
    this.version = version;
    this.record = record;
    this.stores = record.stores;
    this.onversionchange = null;
    this.objectStoreNames = {
      contains: (storeName) => this.stores.has(storeName),
      get length() { return this._db.stores.size; },
      _db: this
    };
  }

  createObjectStore(name, options = {}) {
    if (this.stores.has(name)) throw new Error(`Object store ${name} already exists.`);
    const definition = { keyPath: options.keyPath ?? null, records: new Map(), indexes: new Map() };
    this.stores.set(name, definition);
    return new FakeObjectStore(new FakeTransaction(this, [name], 'versionchange'), name, definition);
  }

  transaction(names, mode = 'readonly') {
    return new FakeTransaction(this, names, mode);
  }

  close() {}
}

export class FakeIndexedDB {
  constructor() {
    this.databases = new Map();
  }

  open(name, version = 1) {
    const request = new FakeRequest();
    setTimeout(() => {
      let record = this.databases.get(name);
      const isNew = !record;
      if (!record) {
        record = { version, stores: new Map() };
        this.databases.set(name, record);
      }
      if (version < record.version) {
        request.error = new Error('VersionError');
        request.onerror?.();
        return;
      }
      const upgrading = isNew || version > record.version;
      if (upgrading) record.version = version;
      const database = new FakeDatabase(name, record.version, record);
      request.result = database;
      if (upgrading) request.onupgradeneeded?.({ oldVersion: isNew ? 0 : record.version, newVersion: version });
      request.onsuccess?.();
    }, 0);
    return request;
  }
}
