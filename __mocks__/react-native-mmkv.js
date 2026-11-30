/**
 * In-memory stand-in for react-native-mmkv, auto-applied by Jest.
 *
 * The real package reaches for the Nitro native module at import time, which does not
 * exist in a Node test runner, so it cannot be loaded at all here — its own built-in test
 * mock is behind that import. This implements the slice of the v4 API Awaaz uses
 * (`createMMKV` plus get/set/remove/clearAll) with the same semantics, including
 * `getString` returning `undefined` for a missing key.
 */

const stores = new Map();

function createMMKV(configuration = {}) {
  const id = configuration.id ?? 'mmkv.default';
  if (!stores.has(id)) {
    stores.set(id, new Map());
  }
  const store = stores.get(id);

  return {
    get id() {
      return id;
    },
    get length() {
      return store.size;
    },
    set(key, value) {
      store.set(key, value);
    },
    getString(key) {
      const value = store.get(key);
      return typeof value === 'string' ? value : undefined;
    },
    getNumber(key) {
      const value = store.get(key);
      return typeof value === 'number' ? value : undefined;
    },
    getBoolean(key) {
      const value = store.get(key);
      return typeof value === 'boolean' ? value : undefined;
    },
    contains(key) {
      return store.has(key);
    },
    remove(key) {
      return store.delete(key);
    },
    getAllKeys() {
      return [...store.keys()];
    },
    clearAll() {
      store.clear();
    },
  };
}

function existsMMKV(id) {
  return stores.has(id);
}

function deleteMMKV(id) {
  return stores.delete(id);
}

module.exports = {createMMKV, existsMMKV, deleteMMKV};
