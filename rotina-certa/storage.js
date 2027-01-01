/* Native APK storage adapter: SQLite/Room is authoritative; import old WebView data once without overwriting an existing database. */
(function () {
  const bridge = window.RotinaCertaAndroid;
  if (!bridge || typeof bridge.storageGet !== "function") return;
  const legacyStorage = window.localStorage;
  try {
    const nativeKeys = JSON.parse(bridge.storageKeys() || "[]");
    if (nativeKeys.length === 0 && legacyStorage && legacyStorage.length > 0 && typeof bridge.storageImport === "function") {
      const legacyValues = {};
      for (let i = 0; i < legacyStorage.length; i++) {
        const key = legacyStorage.key(i);
        if (key !== null) legacyValues[key] = legacyStorage.getItem(key);
      }
      if (!bridge.storageImport(JSON.stringify(legacyValues))) return;
    }
  } catch (error) {
    return;
  }
  const nativeStorage = {
    getItem: function (key) {
      const value = bridge.storageGet(String(key));
      return value === null || typeof value === "undefined" ? null : String(value);
    },
    setItem: function (key, value) {
      bridge.storageSet(String(key), String(value));
    },
    removeItem: function (key) {
      bridge.storageRemove(String(key));
    },
    clear: function () {
      bridge.storageClear();
    },
    key: function (index) {
      try {
        return JSON.parse(bridge.storageKeys())[Number(index)] ?? null;
      } catch (_) {
        return null;
      }
    },
    get length() {
      try {
        return JSON.parse(bridge.storageKeys()).length;
      } catch (_) {
        return 0;
      }
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: nativeStorage });
})();
