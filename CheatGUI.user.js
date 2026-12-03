// ==UserScript==
// @name         Poki GUI
// @namespace    http://poki.com/
// @version      1.1
// @author       Bjarnos
// @description  OP GUI for Poki with a lot of features
// @match        https://*.gdn.poki.com/*/index.html*
// @icon         https://icons.duckduckgo.com/ip2/poki.com.ico
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
    "use strict";

    if (window.__pokiToolLoaded) return;
    window.__pokiToolLoaded = true;

    const textEncoder = new TextEncoder();
    const textDecoder = new TextDecoder();

    const state = {
        minimized: false,
        activeTab: "idb",

        currentStorageType: "local",
        speed: 1,

        idbDatabases: [],
        currentDbName: "/idbfs",
        currentStoreName: "FILE_DATA",
        idbEntries: [],
        idbFilter: "",
        selectedIdbKey: null,
        selectedIdbEntry: null,
        selectedIdbBytes: null,
        selectedIdbParsed: null,
        selectedIdbMode: "text", // "playerprefs" | "json" | "tres" | "text" | "hex"
        hideIdbNonPlayerPrefs: false,
    };

    const protectedStorageKeys = {
        local: new Set(),
        session: new Set()
    };

    const protectedIdbKeys = new Set();
    let bypassWriteProtectionDepth = 0;

    const originalStorageSetItem = Storage.prototype.setItem;
    const originalStorageRemoveItem = Storage.prototype.removeItem;
    const originalStorageClear = Storage.prototype.clear;
    const originalEventTargetAddEventListener = EventTarget.prototype.addEventListener;
    const originalEventTargetRemoveEventListener = EventTarget.prototype.removeEventListener;

    const originalIdbPut = IDBObjectStore.prototype.put;
    const originalIdbAdd = IDBObjectStore.prototype.add;
    const originalIdbDelete = IDBObjectStore.prototype.delete;
    const originalIdbClear = IDBObjectStore.prototype.clear;

    const wrappedListenerMap = new WeakMap();
    let activeGuiControl = null;

    function withWriteProtectionBypass(fn) {
        bypassWriteProtectionDepth++;
        try {
            return fn();
        } finally {
            bypassWriteProtectionDepth--;
        }
    }

    function getStorageTypeFromObject(storage) {
        if (storage === localStorage) return "local";
        if (storage === sessionStorage) return "session";
        return null;
    }

    function protectStorageKey(type, key) {
        if (!type) return;
        protectedStorageKeys[type].add(String(key));
    }

    function getIdbProtectionKey(dbName, storeName, key) {
        return JSON.stringify([String(dbName), String(storeName), String(key)]);
    }

    function protectIdbKey(dbName, storeName, key) {
        protectedIdbKeys.add(getIdbProtectionKey(dbName, storeName, key));
    }

    function isProtectedIdbKey(dbName, storeName, key) {
        return protectedIdbKeys.has(getIdbProtectionKey(dbName, storeName, key));
    }

    function hasProtectedIdbKeysInStore(dbName, storeName) {
        const prefix = JSON.stringify([String(dbName), String(storeName)]).slice(0, -1) + ",";
        for (const key of protectedIdbKeys) {
            if (key.startsWith(prefix)) return true;
        }
        return false;
    }

    function readKeyPathValue(value, keyPath) {
        if (!keyPath) return undefined;

        if (Array.isArray(keyPath)) {
            const out = [];
            for (const part of keyPath) {
                out.push(readKeyPathValue(value, part));
            }
            return out;
        }

        const segments = String(keyPath).split(".");
        let current = value;

        for (const segment of segments) {
            if (current == null || typeof current !== "object" || !(segment in current)) {
                return undefined;
            }
            current = current[segment];
        }

        return current;
    }

    function getEffectiveIdbKey(store, value, key) {
        if (typeof key !== "undefined") return key;
        if (!store || !store.keyPath) return undefined;
        return readKeyPathValue(value, store.keyPath);
    }

    function blockProtectedWrite(message) {
        throw new DOMException(message, "InvalidStateError");
    }

    Storage.prototype.setItem = function (key, value) {
        if (!bypassWriteProtectionDepth) {
            const type = getStorageTypeFromObject(this);
            if (type && protectedStorageKeys[type].has(String(key))) {
                console.warn("[Poki Tool] Blocked storage write to protected key:", type, key);
                return;
            }
        }

        return originalStorageSetItem.call(this, key, value);
    };

    Storage.prototype.removeItem = function (key) {
        if (!bypassWriteProtectionDepth) {
            const type = getStorageTypeFromObject(this);
            if (type && protectedStorageKeys[type].has(String(key))) {
                console.warn("[Poki Tool] Blocked storage delete for protected key:", type, key);
                return;
            }
        }

        return originalStorageRemoveItem.call(this, key);
    };

    Storage.prototype.clear = function () {
        if (!bypassWriteProtectionDepth) {
            const type = getStorageTypeFromObject(this);
            if (type && protectedStorageKeys[type].size) {
                console.warn("[Poki Tool] Blocked storage clear because protected keys exist:", type);
                return;
            }
        }

        return originalStorageClear.call(this);
    };

    IDBObjectStore.prototype.put = function (value, key) {
        if (!bypassWriteProtectionDepth) {
            const effectiveKey = getEffectiveIdbKey(this, value, key);
            if (typeof effectiveKey !== "undefined" && isProtectedIdbKey(this.transaction.db.name, this.name, effectiveKey)) {
                console.warn("[Poki Tool] Blocked IndexedDB put on protected key:", this.transaction.db.name, this.name, effectiveKey);
                blockProtectedWrite("Blocked IndexedDB write to protected key");
            }
        }

        return typeof key === "undefined"
            ? originalIdbPut.call(this, value)
            : originalIdbPut.call(this, value, key);
    };

    IDBObjectStore.prototype.add = function (value, key) {
        if (!bypassWriteProtectionDepth) {
            const effectiveKey = getEffectiveIdbKey(this, value, key);
            if (typeof effectiveKey !== "undefined" && isProtectedIdbKey(this.transaction.db.name, this.name, effectiveKey)) {
                console.warn("[Poki Tool] Blocked IndexedDB add on protected key:", this.transaction.db.name, this.name, effectiveKey);
                blockProtectedWrite("Blocked IndexedDB write to protected key");
            }
        }

        return typeof key === "undefined"
            ? originalIdbAdd.call(this, value)
            : originalIdbAdd.call(this, value, key);
    };

    IDBObjectStore.prototype.delete = function (key) {
        if (!bypassWriteProtectionDepth && isProtectedIdbKey(this.transaction.db.name, this.name, key)) {
            console.warn("[Poki Tool] Blocked IndexedDB delete on protected key:", this.transaction.db.name, this.name, key);
            blockProtectedWrite("Blocked IndexedDB delete of protected key");
        }

        return originalIdbDelete.call(this, key);
    };

    IDBObjectStore.prototype.clear = function () {
        if (!bypassWriteProtectionDepth && hasProtectedIdbKeysInStore(this.transaction.db.name, this.name)) {
            console.warn("[Poki Tool] Blocked IndexedDB clear because protected keys exist:", this.transaction.db.name, this.name);
            blockProtectedWrite("Blocked IndexedDB clear on protected store");
        }

        return originalIdbClear.call(this);
    };

    /* -----------------------------
       IndexedDB / File explorer logic
    ----------------------------- */

    function isPlayerPrefsEntry(item) {
        return /\/PlayerPrefs$/i.test(String(item.key));
    }

    function hasIgnoredMetadataShape(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) return false;

        const hasTimestamp = Object.prototype.hasOwnProperty.call(value, "timestamp");
        const hasMode = Object.prototype.hasOwnProperty.call(value, "mode");
        const hasContents = Object.prototype.hasOwnProperty.call(value, "contents");

        return hasTimestamp && hasMode && !hasContents;
    }

    function shouldIgnoreIdbEntry(key, value) {
        if (String(key).includes("Analytics")) return true; // "ArchivedEvents"
        return hasIgnoredMetadataShape(value);
    }

    function openDb(dbName) {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(dbName);
            req.onerror = () => reject(req.error || new Error("Failed to open IndexedDB: " + dbName));
            req.onsuccess = () => resolve(req.result);
        });
    }

    function txDone(tx) {
        return new Promise((resolve, reject) => {
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error || new Error("Transaction failed"));
            tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
        });
    }

    async function listIndexedDatabases() {
        if (typeof indexedDB.databases === "function") {
            const dbs = await indexedDB.databases();
            return (dbs || [])
                .filter(x => x && x.name)
                .map(x => ({ name: x.name, version: x.version || 1 }))
                .sort((a, b) => a.name.localeCompare(b.name));
        }

        // Fallback for older engines
        return [
            { name: "/idbfs", version: 1 },
            { name: "/userfs", version: 1 }
        ];
    }

    async function listObjectStores(dbName) {
        const db = await openDb(dbName);
        const stores = Array.from(db.objectStoreNames).sort();
        db.close();
        return stores;
    }

    async function getAllEntries(dbName, storeName) {
        const db = await openDb(dbName);
        const tx = db.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);

        const entries = await new Promise((resolve, reject) => {
            const out = [];
            const req = store.openCursor();

            req.onerror = () => reject(req.error || new Error("Cursor failed"));
            req.onsuccess = (e) => {
                const cursor = e.target.result;
                if (!cursor) return resolve(out);

                out.push({
                    key: cursor.primaryKey,
                    value: cursor.value
                });

                cursor.continue();
            };
        });

        await txDone(tx);
        db.close();

        entries.sort((a, b) => String(a.key).localeCompare(String(b.key)));
        return entries.filter(entry => !shouldIgnoreIdbEntry(entry.key, entry.value));
    }

    async function getEntry(path, dbName, storeName) {
        const db = await openDb(dbName);
        const tx = db.transaction(storeName, "readonly");
        const store = tx.objectStore(storeName);

        const value = await new Promise((resolve, reject) => {
            const req = store.get(path);
            req.onerror = () => reject(req.error || new Error("Read failed"));
            req.onsuccess = () => resolve(req.result);
        });

        await txDone(tx);
        db.close();
        return value;
    }

    async function putEntry(path, value, dbName, storeName) {
        const db = await openDb(dbName);
        const tx = db.transaction(storeName, "readwrite");
        const store = tx.objectStore(storeName);
        withWriteProtectionBypass(() => {
            store.put(value, path);
        });
        await txDone(tx);
        db.close();
    }

    function decodeUnsignedFile(contents) {
        const keys = Object.keys(contents).map(Number).sort((a, b) => a - b);
        const bytes = new Uint8Array(keys.length);
        for (let i = 0; i < keys.length; i++) bytes[i] = Number(contents[keys[i]]);
        return bytes;
    }

    function decodeSignedFile(contents) {
        const keys = Object.keys(contents).map(Number).sort((a, b) => a - b);
        const bytes = new Uint8Array(keys.length);
        for (let i = 0; i < keys.length; i++) {
            let v = Number(contents[keys[i]]);
            if (v < 0) v += 256;
            bytes[i] = v;
        }
        return bytes;
    }

    function decodeFileEntry(entry, fallbackSigned = false) {
        if (entry == null) return null;

        // Raw typed array
        if (entry instanceof Uint8Array) return new Uint8Array(entry);
        if (entry instanceof Int8Array) {
            const out = new Uint8Array(entry.length);
            for (let i = 0; i < entry.length; i++) {
                let v = entry[i];
                if (v < 0) v += 256;
                out[i] = v;
            }
            return out;
        }

        // ArrayBuffer
        if (entry instanceof ArrayBuffer) return new Uint8Array(entry);

        // Blob-like entries are not handled here
        if (typeof Blob !== "undefined" && entry instanceof Blob) return null;

        // Emscripten FS node style
        if (entry && entry.contents) {
            let signed = fallbackSigned;
            const tag = entry.contents?.[Symbol.toStringTag] || entry.$contentsType;

            if (entry.contents instanceof Uint8Array) return new Uint8Array(entry.contents);
            if (entry.contents instanceof Int8Array) {
                const src = entry.contents;
                const out = new Uint8Array(src.length);
                for (let i = 0; i < src.length; i++) {
                    let v = src[i];
                    if (v < 0) v += 256;
                    out[i] = v;
                }
                return out;
            }

            if (tag === "Int8Array") signed = true;
            if (tag === "Uint8Array") signed = false;

            return signed ? decodeSignedFile(entry.contents) : decodeUnsignedFile(entry.contents);
        }

        // Plain string value
        if (typeof entry === "string") return textEncoder.encode(entry);

        return null;
    }

    function reencodeLikeOriginal(originalEntry, bytes) {
        if (originalEntry instanceof Uint8Array) return new Uint8Array(bytes);

        if (originalEntry instanceof Int8Array) {
            const out = new Int8Array(bytes.length);
            for (let i = 0; i < bytes.length; i++) {
                out[i] = bytes[i] > 127 ? bytes[i] - 256 : bytes[i];
            }
            return out;
        }

        if (originalEntry instanceof ArrayBuffer) {
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        }

        if (originalEntry && originalEntry.contents) {
            const tag = originalEntry.contents?.[Symbol.toStringTag];

            if (tag === "Int8Array" || originalEntry.contents instanceof Int8Array) {
                const out = new Int8Array(bytes.length);
                for (let i = 0; i < bytes.length; i++) {
                    out[i] = bytes[i] > 127 ? bytes[i] - 256 : bytes[i];
                }
                return {
                    ...originalEntry,
                    contents: out
                };
            }

            return {
                ...originalEntry,
                contents: new Uint8Array(bytes)
            };
        }

        return new Uint8Array(bytes);
    }

    function readU32LE(bytes, offset) {
        return (
            bytes[offset] |
            (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) |
            (bytes[offset + 3] << 24)
        ) >>> 0;
    }

    function writeU32LE(value) {
        return new Uint8Array([
            value & 0xff,
            (value >>> 8) & 0xff,
            (value >>> 16) & 0xff,
            (value >>> 24) & 0xff
        ]);
    }

    function readI32LE(bytes, offset) {
        const u = readU32LE(bytes, offset);
        return u > 0x7fffffff ? u - 0x100000000 : u;
    }

    function readF32LE(bytes, offset) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return view.getFloat32(offset, true);
    }

    function writeF32LE(value) {
        const out = new Uint8Array(4);
        const view = new DataView(out.buffer);
        view.setFloat32(0, value, true);
        return out;
    }

    function concatUint8Arrays(parts) {
        let total = 0;
        for (const p of parts) total += p.length;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const p of parts) {
            out.set(p, offset);
            offset += p.length;
        }
        return out;
    }

    function ascii(bytes) {
        return String.fromCharCode(...bytes);
    }

    function parseUnityPrf(bytes) {
        const magic = ascii(bytes.slice(0, 8));
        if (magic !== "UnityPrf") throw new Error("Not a UnityPrf blob");

        const header = bytes.slice(0, 16);
        const entries = [];
        const values = {};
        let offset = 16;

        while (offset < bytes.length) {
            const entryStart = offset;

            if (offset >= bytes.length) break;
            const keyLen = bytes[offset++];

            if (!keyLen) break;

            if (offset + keyLen > bytes.length) {
                entries.push({
                    key: `(truncated key @ ${entryStart})`,
                    type: "parse_error",
                    value: "[truncated key]",
                    rawLength: bytes.length - entryStart,
                    rawBytes: bytes.slice(entryStart),
                    marker: null,
                    error: "Truncated key",
                    editable: false
                });
                break;
            }

            const key = textDecoder.decode(bytes.slice(offset, offset + keyLen));
            offset += keyLen;

            if (offset >= bytes.length) {
                entries.push({
                    key,
                    type: "parse_error",
                    value: "[missing marker]",
                    rawLength: bytes.length - entryStart,
                    rawBytes: bytes.slice(entryStart),
                    marker: null,
                    error: "Missing value marker",
                    editable: false
                });
                values[key] = "[missing marker]";
                break;
            }

            const markerOffset = offset;
            const marker = bytes[offset++];

            let value = null;
            let type = null;
            let rawLength = 0;
            let entryEnd = offset;
            let editable = true;
            let error = null;

            try {
                if (marker === 0xfe) {
                    if (offset + 4 > bytes.length) throw new Error("Truncated int32 value");
                    value = readI32LE(bytes, offset);
                    offset += 4;
                    type = "int32";
                    rawLength = 4;
                    entryEnd = offset;
                } else if (marker === 0xfd) {
                    if (offset + 4 > bytes.length) throw new Error("Truncated float32 value");
                    value = readF32LE(bytes, offset);
                    offset += 4;
                    type = "float32";
                    rawLength = 4;
                    entryEnd = offset;
                } else if (marker === 0x80) {
                    if (offset + 4 > bytes.length) throw new Error("Truncated long string length");
                    const len = readU32LE(bytes, offset);
                    offset += 4;
                    if (offset + len > bytes.length) throw new Error("Truncated long string value");
                    value = textDecoder.decode(bytes.slice(offset, offset + len));
                    offset += len;
                    type = "string";
                    rawLength = len;
                    entryEnd = offset;
                } else if (marker < 0x80) {
                    const len = marker;
                    if (offset + len > bytes.length) throw new Error("Truncated short string value");
                    value = textDecoder.decode(bytes.slice(offset, offset + len));
                    offset += len;
                    type = "string";
                    rawLength = len;
                    entryEnd = offset;
                } else {
                    type = "unknown";
                    value = `[unknown marker 0x${marker.toString(16)}]`;
                    rawLength = bytes.length - markerOffset;
                    entryEnd = bytes.length;
                    editable = false;
                    error = `Unknown marker 0x${marker.toString(16)} at offset ${markerOffset}`;
                }
            } catch (err) {
                type = "parse_error";
                value = `[${err.message}]`;
                rawLength = bytes.length - markerOffset;
                entryEnd = bytes.length;
                editable = false;
                error = err.message;
            }

            const rawBytes = bytes.slice(entryStart, entryEnd);

            const entry = {
                key,
                type,
                value,
                rawLength,
                rawBytes,
                marker,
                error,
                editable
            };

            entries.push(entry);
            values[key] = value;

            if (type === "unknown" || type === "parse_error") break;
        }

        return { magic, header, entries, values };
    }

    function buildUnityPrf(parsed, overrides) {
        const parts = [parsed.header];

        for (const entry of parsed.entries) {
            const key = entry.key;
            const hasOverride = Object.prototype.hasOwnProperty.call(overrides, key);
            const value = hasOverride ? overrides[key] : entry.value;

            if ((entry.type === "unknown" || entry.type === "parse_error") && !hasOverride) {
                parts.push(entry.rawBytes);
                continue;
            }

            if (entry.type === "unknown" || entry.type === "parse_error") {
                parts.push(entry.rawBytes);
                continue;
            }

            const keyBytes = textEncoder.encode(key);
            parts.push(Uint8Array.of(keyBytes.length));
            parts.push(keyBytes);

            if (entry.type === "int32") {
                const n = typeof value === "number" ? value : Number(value);
                parts.push(Uint8Array.of(0xfe));
                parts.push(writeU32LE((n | 0) >>> 0));
            } else if (entry.type === "float32") {
                const n = typeof value === "number" ? value : Number(value);
                parts.push(Uint8Array.of(0xfd));
                parts.push(writeF32LE(n));
            } else {
                const str = String(value);
                const valueBytes = textEncoder.encode(str);

                if (valueBytes.length < 0x80) {
                    parts.push(Uint8Array.of(valueBytes.length));
                } else {
                    parts.push(Uint8Array.of(0x80));
                    parts.push(writeU32LE(valueBytes.length));
                }

                parts.push(valueBytes);
            }
        }

        parts.push(Uint8Array.of(0));
        return concatUint8Arrays(parts);
    }

    function isProbablyText(bytes) {
        if (!bytes || !bytes.length) return true;

        let printable = 0;
        let weird = 0;

        for (let i = 0; i < bytes.length; i++) {
            const b = bytes[i];

            if (b === 9 || b === 10 || b === 13) {
                printable++;
                continue;
            }

            if (b >= 32 && b <= 126) {
                printable++;
                continue;
            }

            if (b === 0) {
                weird += 3;
                continue;
            }

            if (b >= 128) {
                printable++;
                continue;
            }

            weird++;
        }

        return printable >= weird;
    }

    function bytesToHex(bytes) {
        return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(" ");
    }

    function hexToBytes(str) {
        const clean = str.replace(/[^0-9a-f]/gi, "");
        if (clean.length % 2 !== 0) throw new Error("Hex length must be even");
        const out = new Uint8Array(clean.length / 2);
        for (let i = 0; i < out.length; i++) {
            out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
        }
        return out;
    }

    function uint8ToBase64(bytes) {
        let binary = "";
        const chunkSize = 0x8000;

        for (let i = 0; i < bytes.length; i += chunkSize) {
            const chunk = bytes.subarray(i, i + chunkSize);
            binary += String.fromCharCode(...chunk);
        }

        return btoa(binary);
    }

    function pathKey(path) {
        return JSON.stringify(path);
    }

    function startsWithPath(path, prefix) {
        if (prefix.length > path.length) return false;
        for (let i = 0; i < prefix.length; i++) {
            if (path[i] !== prefix[i]) return false;
        }
        return true;
    }

    function recursivelyParseJsonStrings(value, path = [], stringifiedPaths = new Set()) {
        if (typeof value === "string") {
            const trimmed = value.trim();
            if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) {
                return value;
            }

            try {
                const parsed = JSON.parse(trimmed);
                if (!parsed || typeof parsed !== "object") return value;
                stringifiedPaths.add(pathKey(path));
                return recursivelyParseJsonStrings(parsed, path, stringifiedPaths);
            } catch {
                return value;
            }
        }

        if (Array.isArray(value)) {
            return value.map((item, index) => recursivelyParseJsonStrings(item, path.concat(index), stringifiedPaths));
        }

        if (value && typeof value === "object") {
            const out = {};
            for (const [k, v] of Object.entries(value)) {
                out[k] = recursivelyParseJsonStrings(v, path.concat(k), stringifiedPaths);
            }
            return out;
        }

        return value;
    }

    function parseJsonWithNestedStrings(value) {
        const stringifiedPaths = new Set();
        const parsedValue = recursivelyParseJsonStrings(value, [], stringifiedPaths);
        return {
            value: parsedValue,
            isArray: Array.isArray(parsedValue),
            stringifiedPaths
        };
    }

    function recursivelyRestoreJsonStrings(value, path = [], stringifiedPaths = new Set()) {
        let next = value;

        if (Array.isArray(value)) {
            next = value.map((item, index) => recursivelyRestoreJsonStrings(item, path.concat(index), stringifiedPaths));
        } else if (value && typeof value === "object") {
            next = {};
            for (const [k, v] of Object.entries(value)) {
                next[k] = recursivelyRestoreJsonStrings(v, path.concat(k), stringifiedPaths);
            }
        }

        if (stringifiedPaths.has(pathKey(path))) {
            return JSON.stringify(next);
        }

        return next;
    }

    function subsetStringifiedPaths(stringifiedPaths, prefix) {
        const out = new Set();

        for (const key of stringifiedPaths || []) {
            const path = JSON.parse(key);
            if (startsWithPath(path, prefix)) {
                out.add(pathKey(path.slice(prefix.length)));
            }
        }

        return out;
    }

    function replaceStringifiedPathSubset(stringifiedPaths, prefix, nextSubset) {
        const out = new Set();

        for (const key of stringifiedPaths || []) {
            const path = JSON.parse(key);
            if (!startsWithPath(path, prefix)) {
                out.add(key);
            }
        }

        for (const key of nextSubset || []) {
            const path = JSON.parse(key);
            out.add(pathKey(prefix.concat(path)));
        }

        return out;
    }

    function tryParseJsonText(text) {
        if (typeof text !== "string") return null;

        const trimmed = text.trim();
        if (!trimmed) return null;
        if (trimmed[0] !== "{" && trimmed[0] !== "[") return null;

        try {
            const value = JSON.parse(trimmed);
            if (!value || typeof value !== "object") return null;
            return parseJsonWithNestedStrings(value);
        } catch {
            return null;
        }
    }

    function isTresLike(key, text) {
        const path = String(key || "");
        const trimmed = String(text || "").trimStart();
        return path.toLowerCase().endsWith(".tres") || trimmed.startsWith("[gd_resource");
    }

    function createTresRawValue(raw) {
        return {
            __tresRaw: true,
            raw
        };
    }

    function isTresRawValue(value) {
        return !!(value && typeof value === "object" && value.__tresRaw === true);
    }

    function formatTresValue(value) {
        if (isTresRawValue(value)) return value.raw;

        try {
            return serializeTresValue(value);
        } catch {
            return String(value);
        }
    }

    function parseTresValue(text) {
        const source = String(text ?? "");
        let index = 0;

        function skipWhitespace() {
            while (index < source.length && /\s/.test(source[index])) index++;
        }

        function parseString() {
            const quote = source[index++];
            let out = "";

            while (index < source.length) {
                const ch = source[index++];

                if (ch === "\\") {
                    if (index >= source.length) {
                        out += "\\";
                        break;
                    }

                    const next = source[index++];
                    if (next === "n") out += "\n";
                    else if (next === "r") out += "\r";
                    else if (next === "t") out += "\t";
                    else out += next;
                    continue;
                }

                if (ch === quote) return out;
                out += ch;
            }

            throw new Error("Unterminated string");
        }

        function parseIdentifier() {
            const start = index;
            while (index < source.length && /[A-Za-z0-9_]/.test(source[index])) index++;
            return source.slice(start, index);
        }

        function parseNumber() {
            const match = source.slice(index).match(/^-?(?:\d+\.\d+|\d+\.|\.\d+|\d+)(?:[eE][+-]?\d+)?/);
            if (!match) throw new Error("Invalid number");
            index += match[0].length;
            return Number(match[0]);
        }

        function parseRawCallOrIdentifier() {
            const start = index;
            const ident = parseIdentifier();
            if (!ident) throw new Error("Unexpected token");

            skipWhitespace();

            if (source[index] === "(") {
                let depth = 0;
                while (index < source.length) {
                    const ch = source[index++];
                    if (ch === "\"" || ch === "'") {
                        index--;
                        parseString();
                        continue;
                    }
                    if (ch === "(") depth++;
                    else if (ch === ")") {
                        depth--;
                        if (depth === 0) break;
                    }
                }
                return createTresRawValue(source.slice(start, index).trim());
            }

            if (ident === "true") return true;
            if (ident === "false") return false;
            if (ident === "null" || ident === "nil") return null;
            return createTresRawValue(ident);
        }

        function parseArray() {
            index++; // [
            const out = [];

            while (index < source.length) {
                skipWhitespace();
                if (source[index] === "]") {
                    index++;
                    return out;
                }

                out.push(parseValue());
                skipWhitespace();

                if (source[index] === ",") {
                    index++;
                    continue;
                }

                if (source[index] === "]") {
                    index++;
                    return out;
                }
            }

            throw new Error("Unterminated array");
        }

        function parseValue() {
            skipWhitespace();
            const ch = source[index];

            if (ch === "[") return parseArray();
            if (ch === "\"" || ch === "'") return parseString();
            if (ch === "-" || ch === "." || /\d/.test(ch)) return parseNumber();
            return parseRawCallOrIdentifier();
        }

        const value = parseValue();
        skipWhitespace();
        if (index !== source.length) throw new Error("Unexpected trailing content");
        return value;
    }

    function serializeTresValue(value) {
        if (isTresRawValue(value)) return value.raw;
        if (Array.isArray(value)) {
            if (!value.length) return "[  ]";
            return `[ ${value.map(item => serializeTresValue(item)).join(", ")} ]`;
        }
        if (typeof value === "string") {
            return JSON.stringify(value);
        }
        if (typeof value === "number") {
            return Number.isFinite(value) ? String(value) : "0";
        }
        if (typeof value === "boolean") {
            return value ? "true" : "false";
        }
        if (value == null) {
            return "null";
        }

        return JSON.stringify(value);
    }

    function parseTresText(text) {
        if (!isTresLike("", text)) return null;

        const lines = String(text).split(/\r?\n/);
        let resourceStart = -1;
        let resourceEnd = lines.length;

        for (let i = 0; i < lines.length; i++) {
            if (lines[i].trim() === "[resource]") {
                resourceStart = i;
                break;
            }
        }

        if (resourceStart === -1) return null;

        for (let i = resourceStart + 1; i < lines.length; i++) {
            const trimmed = lines[i].trim();
            if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
                resourceEnd = i;
                break;
            }
        }

        const values = {};
        const entries = [];

        for (let i = resourceStart + 1; i < resourceEnd; i++) {
            const line = lines[i];
            const match = line.match(/^(\s*)([A-Za-z0-9_]+)(\s*=\s*)(.*)$/);
            if (!match) continue;

            const [, indent, key, separator, rawValue] = match;
            let value;
            let editable = true;
            let error = null;

            try {
                value = parseTresValue(rawValue.trim());
            } catch (err) {
                value = createTresRawValue(rawValue.trim());
                editable = false;
                error = err.message;
            }

            values[key] = value;
            entries.push({
                key,
                value,
                editable,
                error,
                indent,
                separator,
                lineIndex: i
            });
        }

        return {
            text,
            values,
            entries,
            lines,
            resourceStart,
            resourceEnd
        };
    }

    function buildTresText(parsed, overrides) {
        const lines = parsed.lines.slice();
        const nextValues = { ...parsed.values, ...overrides };

        for (const entry of parsed.entries) {
            const value = Object.prototype.hasOwnProperty.call(nextValues, entry.key)
                ? nextValues[entry.key]
                : entry.value;
            lines[entry.lineIndex] = `${entry.indent}${entry.key}${entry.separator}${serializeTresValue(value)}`;
        }

        return lines.join("\n");
    }

    function tryParseObjectValue(value) {
        if (!value || typeof value !== "object") return null;

        try {
            JSON.stringify(value);
        } catch {
            return null;
        }

        return parseJsonWithNestedStrings(value);
    }

    function formatJsonValue(value) {
        if (typeof value === "string") return value;

        try {
            return JSON.stringify(value, null, 2);
        } catch {
            return String(value);
        }
    }

    function parseEditorValue(raw) {
        const trimmed = raw.trim();
        if (!trimmed) return "";

        try {
            return JSON.parse(trimmed);
        } catch {
            return raw;
        }
    }

    function parseTresEditorValue(raw) {
        const trimmed = raw.trim();
        if (!trimmed) return "";
        return parseTresValue(trimmed);
    }

    function updateJsonContainerValue(container, key, value, isArray = false) {
        if (isArray) {
            const copy = Array.isArray(container) ? container.slice() : [];
            copy[Number(key)] = value;
            return copy;
        }

        return {
            ...container,
            [key]: value
        };
    }

    function analyzeEntry(key, entry) {
        if (shouldIgnoreIdbEntry(key, entry)) {
            return {
                bytes: null,
                mode: "ignored",
                parsed: null,
                text: ""
            };
        }

        const bytes = decodeFileEntry(entry);
        if (!bytes) {
            if (entry && typeof entry === "object") {
                const parsed = tryParseObjectValue(entry);
                let text;
                try {
                    text = JSON.stringify(entry, null, 2);
                } catch {
                    text = String(entry);
                }

                return {
                    bytes: null,
                    mode: parsed ? "json" : "object",
                    parsed,
                    text
                };
            }

            return {
                bytes: null,
                mode: "text",
                parsed: null,
                text: String(entry ?? "")
            };
        }

        if (/\/PlayerPrefs$/i.test(String(key))) {
            try {
                const parsed = parseUnityPrf(bytes);
                return {
                    bytes,
                    mode: "playerprefs",
                    parsed,
                    text: null
                };
            } catch (_) {}
        }

        if (isProbablyText(bytes)) {
            const text = textDecoder.decode(bytes);
            const tres = isTresLike(key, text) ? parseTresText(text) : null;

            if (tres) {
                return {
                    bytes,
                    mode: "tres",
                    parsed: tres,
                    text
                };
            }

            const json = tryParseJsonText(text);

            if (json) {
                return {
                    bytes,
                    mode: "json",
                    parsed: json,
                    text
                };
            }

            return {
                bytes,
                mode: "text",
                parsed: null,
                text
            };
        }

        return {
            bytes,
            mode: "hex",
            parsed: null,
            text: bytesToHex(bytes)
        };
    }

    async function loadIdbExplorer() {
        state.idbDatabases = await listIndexedDatabases();

        if (!state.idbDatabases.some(x => x.name === state.currentDbName)) {
            state.currentDbName = state.idbDatabases[0]?.name || "/idbfs";
        }

        const stores = await listObjectStores(state.currentDbName);

        if (!stores.includes(state.currentStoreName)) {
            state.currentStoreName = stores[0] || "";
        }

        if (!state.currentStoreName) {
            state.idbEntries = [];
            state.selectedIdbKey = null;
            state.selectedIdbEntry = null;
            state.selectedIdbBytes = null;
            state.selectedIdbParsed = null;
            return;
        }

        state.idbEntries = await getAllEntries(state.currentDbName, state.currentStoreName);

        if (state.selectedIdbKey) {
            const found = state.idbEntries.find(x => String(x.key) === String(state.selectedIdbKey));
            if (!found) {
                state.selectedIdbKey = null;
                state.selectedIdbEntry = null;
                state.selectedIdbBytes = null;
                state.selectedIdbParsed = null;
            }
        }
    }

    async function selectIdbEntry(key) {
        const entry = await getEntry(key, state.currentDbName, state.currentStoreName);
        const analyzed = analyzeEntry(key, entry);

        state.selectedIdbKey = key;
        state.selectedIdbEntry = entry;
        state.selectedIdbBytes = analyzed.bytes;
        state.selectedIdbParsed = analyzed.parsed;
        state.selectedIdbMode = analyzed.mode;

        console.log("IDB entry", key, entry, {
            type: typeof entry,
            ctor: entry?.constructor?.name,
            keys: entry && typeof entry === "object" ? Object.keys(entry) : null
        });

        return analyzed;
    }

    async function saveSelectedIdbText(newText) {
        if (!state.selectedIdbKey) throw new Error("No file selected");

        const original = state.selectedIdbEntry;
        let newValue;

        if (state.selectedIdbMode === "playerprefs") {
            throw new Error("Use PlayerPrefs row save buttons for parsed PlayerPrefs");
        } else if (state.selectedIdbMode === "hex") {
            const bytes = hexToBytes(newText);
            newValue = reencodeLikeOriginal(original, bytes);
        } else {
            const bytes = textEncoder.encode(newText);
            newValue = reencodeLikeOriginal(original, bytes);
        }

        if (newValue && newValue.contents) {
            newValue.timestamp = new Date();
        }

        await putEntry(state.selectedIdbKey, newValue, state.currentDbName, state.currentStoreName);
        protectIdbKey(state.currentDbName, state.currentStoreName, state.selectedIdbKey);
        await selectIdbEntry(state.selectedIdbKey);
    }

    async function setSelectedIdbJsonValue(jsonKey, rawValue) {
        if (!state.selectedIdbKey || state.selectedIdbMode !== "json" || !state.selectedIdbParsed) {
            throw new Error("No JSON entry selected");
        }

        const branchPath = state.selectedIdbParsed.isArray ? [Number(jsonKey)] : [jsonKey];
        const branchStringifiedPaths = subsetStringifiedPaths(state.selectedIdbParsed.stringifiedPaths, branchPath);
        const editedValue = parseEditorValue(rawValue);

        const nextParsedJson = updateJsonContainerValue(
            state.selectedIdbParsed.value,
            jsonKey,
            editedValue,
            state.selectedIdbParsed.isArray
        );

        const nextStringifiedPaths = replaceStringifiedPathSubset(
            state.selectedIdbParsed.stringifiedPaths,
            branchPath,
            branchStringifiedPaths
        );

        const nextJson = recursivelyRestoreJsonStrings(nextParsedJson, [], nextStringifiedPaths);

        let newValue;

        if (state.selectedIdbBytes) {
            const newText = JSON.stringify(nextJson, null, 2);
            newValue = reencodeLikeOriginal(state.selectedIdbEntry, textEncoder.encode(newText));

            if (newValue && newValue.contents) {
                newValue.timestamp = new Date();
            }
        } else {
            newValue = nextJson;
        }

        await putEntry(state.selectedIdbKey, newValue, state.currentDbName, state.currentStoreName);
        protectIdbKey(state.currentDbName, state.currentStoreName, state.selectedIdbKey);
        await selectIdbEntry(state.selectedIdbKey);
    }

    async function setSelectedIdbTresValue(tresKey, rawValue) {
        if (!state.selectedIdbKey || state.selectedIdbMode !== "tres" || !state.selectedIdbParsed || !state.selectedIdbBytes) {
            throw new Error("No .tres entry selected");
        }

        const editedValue = parseTresEditorValue(rawValue);
        const newText = buildTresText(state.selectedIdbParsed, { [tresKey]: editedValue });
        const newValue = reencodeLikeOriginal(state.selectedIdbEntry, textEncoder.encode(newText));

        if (newValue && newValue.contents) {
            newValue.timestamp = new Date();
        }

        await putEntry(state.selectedIdbKey, newValue, state.currentDbName, state.currentStoreName);
        protectIdbKey(state.currentDbName, state.currentStoreName, state.selectedIdbKey);
        await selectIdbEntry(state.selectedIdbKey);
    }

    async function setPlayerPrefs(patch) {
        if (!state.selectedIdbKey || !state.selectedIdbParsed || state.selectedIdbMode !== "playerprefs") {
            throw new Error("No PlayerPrefs file selected");
        }

        const current = {
            key: state.selectedIdbKey,
            entry: state.selectedIdbEntry,
            parsed: state.selectedIdbParsed
        };

        const merged = { ...current.parsed.values, ...patch };
        const newBytes = buildUnityPrf(current.parsed, merged);
        let newEntry = reencodeLikeOriginal(current.entry, newBytes);

        if (newEntry && newEntry.contents) {
            newEntry.timestamp = new Date();
        }

        await putEntry(current.key, newEntry, state.currentDbName, state.currentStoreName);
        protectIdbKey(state.currentDbName, state.currentStoreName, current.key);
        await selectIdbEntry(current.key);

        return {
            path: current.key,
            oldValues: current.parsed.values,
            newValues: merged
        };
    }

    async function setOne(key, value) {
        return setPlayerPrefs({ [key]: value });
    }

    async function dumpSelectedFileBase64() {
        if (!state.selectedIdbKey || !state.selectedIdbBytes) {
            throw new Error("No file selected");
        }

        return {
            path: state.selectedIdbKey,
            size: state.selectedIdbBytes.length,
            base64: uint8ToBase64(state.selectedIdbBytes)
        };
    }

    /* -----------------------------
       Storage editor logic
    ----------------------------- */

    function getStorageObject(type) {
        return type === "session" ? sessionStorage : localStorage;
    }

    function shouldIgnoreStorageKey(type, key) {
        return type === "local" && (key === "savegame_idbfs_hash" || key.startsWith("poki_") || key.startsWith("GA::"));
    }

    function listStorage(type = state.currentStorageType) {
        const storage = getStorageObject(type);
        const out = [];
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (shouldIgnoreStorageKey(type, key)) continue;
            out.push({ key, value: storage.getItem(key) });
        }
        out.sort((a, b) => a.key.localeCompare(b.key));
        return out;
    }

    function setStorageValue(type, key, value) {
        withWriteProtectionBypass(() => {
            getStorageObject(type).setItem(key, value);
        });
        protectStorageKey(type, key);
    }

    function deleteStorageValue(type, key) {
        withWriteProtectionBypass(() => {
            getStorageObject(type).removeItem(key);
        });
        protectStorageKey(type, key);
    }

    function setStorageJsonValue(type, storageKey, jsonKey, rawValue) {
        const storage = getStorageObject(type);
        const current = storage.getItem(storageKey);
        const parsed = tryParseJsonText(current);

        if (!parsed) {
            throw new Error("Storage value is not valid JSON");
        }

        const branchPath = parsed.isArray ? [Number(jsonKey)] : [jsonKey];
        const branchStringifiedPaths = subsetStringifiedPaths(parsed.stringifiedPaths, branchPath);
        const editedValue = parseEditorValue(rawValue);

        const nextParsedJson = updateJsonContainerValue(
            parsed.value,
            jsonKey,
            editedValue,
            parsed.isArray
        );

        const nextStringifiedPaths = replaceStringifiedPathSubset(
            parsed.stringifiedPaths,
            branchPath,
            branchStringifiedPaths
        );

        const nextJson = recursivelyRestoreJsonStrings(nextParsedJson, [], nextStringifiedPaths);
        withWriteProtectionBypass(() => {
            storage.setItem(storageKey, JSON.stringify(nextJson, null, 2));
        });
        protectStorageKey(type, storageKey);
    }

    /* -----------------------------
       Game speed
    ----------------------------- */

    const startDn = Date.now();
    const startPn = performance.now();

    const oldDn = Date.now;
    const oldPn = performance.now;

    let timeOffset = 0;
    let multiplier = 1;

    const speedHackDateNow = function () {
        const real = oldDn.call(Date);
        const elapsed = (real - startDn) * multiplier;
        return Math.floor(startDn + elapsed + timeOffset);
    };

    const speedHackPerformanceNow = function () {
        const real = oldPn.call(performance);
        const elapsed = (real - startPn) * multiplier;
        return startPn + elapsed + timeOffset;
    };

    Date.now = speedHackDateNow;
    performance.now = speedHackPerformanceNow;

    function setGameSpeed(speed) {
        multiplier = speed;
        updateSpeedometer();
        setStatus("Speed set to " + speed.toFixed(2) + "x");
    }

    function adjustTimeOffsetByMs(deltaMs, label) {
        timeOffset += deltaMs;
        const direction = deltaMs >= 0 ? "forward" : "backward";
        setStatus(label + " " + direction);
    }

    function adjustTimeOffsetByCalendar(unit, delta) {
        const current = new Date(speedHackDateNow());
        const next = new Date(current.getTime());

        if (unit === "month") {
            next.setMonth(next.getMonth() + delta);
        } else if (unit === "year") {
            next.setFullYear(next.getFullYear() + delta);
        }

        timeOffset += next.getTime() - current.getTime();
        setStatus("1 " + unit + " " + (delta >= 0 ? "forward" : "backward"));
    }

    function toggleBackwardSpeed() {
        if (multiplier > 0) {
            multiplier = -multiplier;
        } else if (multiplier < 0) {
            multiplier = Math.abs(multiplier);
        } else {
            multiplier = -1;
        }

        setGameSpeed(multiplier);
    }

    /* -----------------------------
       GUI
    ----------------------------- */

    const css = `
#umt-root{
  width:100%;
  height:100%;
  font:12px/1.4 Arial,sans-serif;
  color:#e5e7eb;
}
#umt-window{
  width:100%;
  height:100%;
  display:flex;
  flex-direction:column;
  box-sizing:border-box;
  background:#111318;
  border:1px solid #262a33;
  border-radius:8px;
  overflow:hidden;
  box-shadow:0 8px 24px rgba(0,0,0,.28);
}
#umt-window.collapsed{
  height:auto;
}
#umt-body{
  padding:8px;
  overflow:auto;
  flex:1;
  min-height:0;
  display:flex;
  flex-direction:column;
}
#umt-header{
  display:flex;
  align-items:center;
  justify-content:space-between;
  padding:8px 10px;
  background:#151922;
  border-bottom:1px solid #262a33;
  cursor:move;
  user-select:none;
}
#umt-title{
  font-weight:600;
  font-size:12px;
  color:#f3f4f6;
}
#umt-head-btns{
  display:flex;
  gap:6px;
}
.umt-btn,.umt-tab,.umt-small-btn{
  appearance:none;
  border:1px solid #2d3340;
  background:#181c24;
  color:#e5e7eb;
  border-radius:6px;
  cursor:pointer;
  transition:background .12s ease,border-color .12s ease;
}
.umt-btn:hover,.umt-tab:hover,.umt-small-btn:hover{
  background:#1d222c;
  border-color:#3a4252;
}
.umt-btn{
  padding:5px 8px;
}
.umt-small-btn{
  padding:4px 7px;
  font-size:11px;
}
#umt-tabs{
  display:flex;
  gap:6px;
  padding:8px;
  border-bottom:1px solid #262a33;
  background:#111318;
}
.umt-tab{
  padding:5px 8px;
  font-size:11px;
}
.umt-tab.active{
  background:#202634;
  border-color:#44506a;
}
.umt-panel{display:none}
.umt-panel.active{
  display:flex;
  flex-direction:column;
  flex:1;
  min-height:0;
}
.umt-row{
  display:flex;
  gap:6px;
  align-items:center;
  margin-bottom:6px;
}
.umt-col{
  display:flex;
  flex-direction:column;
  gap:6px;
}
.umt-grow{flex:1}
.umt-input,.umt-select,.umt-textarea{
  width:100%;
  box-sizing:border-box;
  background:#0f1218;
  color:#f3f4f6;
  border:1px solid #2a303b;
  border-radius:6px;
  padding:6px 8px;
  outline:none;
  box-shadow:none;
}
.umt-input:focus,.umt-select:focus,.umt-textarea:focus{
  border-color:#4b5563;
}
.umt-textarea{
  min-height:72px;
  resize:vertical;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
}
.umt-list{
  flex:1;
  min-height:0;
  overflow:auto;
}
.umt-item{
  padding:8px;
  border-bottom:1px solid #1e2430;
}
.umt-item:last-child{
  border-bottom:none;
}
.umt-key{
  font-weight:600;
  word-break:break-all;
  margin-bottom:6px;
}
.umt-inline-editor{
  min-height:54px;
  margin-bottom:6px;
}
.umt-actions{
  display:flex;
  gap:6px;
}
#umt-status{
  padding:7px 10px;
  border-top:1px solid #262a33;
  color:#9ca3af;
  font-size:11px;
  background:#111318;
}
#umt-speedometer{
  position:relative;
  height:12px;
  border-radius:999px;
  overflow:hidden;
  background:#0f1218;
  border:1px solid #262a33;
}
#umt-speed-fill{
  height:100%;
  width:20%;
  background:#5b6475;
}
#umt-speed-label{
  text-align:center;
  font-weight:600;
  margin-top:6px;
}
.umt-note{
  opacity:.8;
  font-size:11px;
  margin-bottom:6px;
  word-break:break-all;
}
#umt-context-menu{
  position:fixed;
  display:none;
  min-width:160px;
  padding:6px;
  box-sizing:border-box;
  background:#151922;
  border:1px solid #2d3340;
  border-radius:8px;
  box-shadow:0 10px 24px rgba(0,0,0,.35);
  z-index:2147483647;
}
.umt-menu-btn{
  width:100%;
  text-align:left;
  padding:7px 9px;
  border:1px solid transparent;
  background:transparent;
  color:#f3f4f6;
  border-radius:6px;
  cursor:pointer;
}
.umt-menu-btn:hover{
  background:#202634;
  border-color:#44506a;
}
`;

    const shell = document.createElement("div");
    shell.id = "umt-shell";
    shell.style.position = "fixed";
    shell.style.top = "12px";
    shell.style.left = (window.innerWidth - 352) + "px";
    shell.style.width = "340px";
    shell.style.height = "min(85vh, 700px)";
    shell.style.zIndex = "2147483647";
    shell.style.pointerEvents = "auto";
    shell.style.background = "transparent";
    shell.style.transform = "translate3d(0,0,0)";
    shell.style.willChange = "transform";
    shell.style.overflow = "hidden";

    document.documentElement.appendChild(shell);

    const frameDoc = document;
    const root = frameDoc.createElement("div");
    root.id = "umt-root";
    root.innerHTML = `
    <style>${css}</style>
    <div id="umt-window">
        <div id="umt-header">
        <div id="umt-title">Poki Tool</div>
        <div id="umt-head-btns">
            <button class="umt-small-btn" id="umt-refresh">Refresh</button>
            <button class="umt-small-btn" id="umt-minimize">_</button>
        </div>
        </div>

        <div id="umt-tabs">
        <button class="umt-tab active" data-tab="idb">IndexedDB</button>
        <button class="umt-tab" data-tab="storage">Storage</button>
        <button class="umt-tab" data-tab="speed">Speed</button>
        </div>

        <div id="umt-body">
            <div class="umt-panel active" data-panel="idb">
                <div class="umt-row">
                    <select class="umt-select" id="umt-idb-db" style="width:120px"></select>
                    <select class="umt-select" id="umt-idb-store" style="width:120px"></select>
                    <button class="umt-btn" id="umt-idb-load">Load</button>
                </div>

                <div class="umt-row">
                    <div class="umt-grow" id="umt-idb-search-host"></div>
                </div>

                <div class="umt-row" style="margin-top:-2px;">
                    <label style="display:flex; align-items:center; gap:6px; cursor:pointer; user-select:none;">
                        <input type="checkbox" id="umt-idb-hide-noncontents">
                        <span>Hide non-playerprefs entries</span>
                    </label>
                </div>

                <div class="umt-note" id="umt-idb-path">Path: not loaded</div>

                <div class="umt-row" style="align-items:stretch; min-height: 320px;">
                    <div class="umt-list" id="umt-idb-list" style="width:42%; border:1px solid #1e2430; border-radius:6px;"></div>
                    <div class="umt-col umt-grow" style="width:58%;">
                        <div class="umt-note" id="umt-idb-meta">No file selected</div>
                        <div class="umt-list" id="umt-idb-editor" style="border:1px solid #1e2430; border-radius:6px; padding:8px;"></div>
                    </div>
                </div>
            </div>

            <div class="umt-panel" data-panel="storage">
                <div class="umt-row">
                <select class="umt-select" id="umt-storage-type" style="width:110px">
                    <option value="local">localStorage</option>
                    <option value="session">sessionStorage</option>
                </select>
                <div class="umt-grow" id="umt-storage-search-host"></div>
                <button class="umt-btn" id="umt-storage-load">Load</button>
                </div>
                <div class="umt-list" id="umt-storage-list"></div>
            </div>

            <div class="umt-panel" data-panel="speed">
                <div id="umt-speedometer"><div id="umt-speed-fill"></div></div>
                <div id="umt-speed-label">1.00x</div>
                <div class="umt-row" style="margin-top:8px">
                <input class="umt-input umt-grow" id="umt-speed-range" type="range" min="0.1" max="100" step="0.05" value="1">
                </div>
                <div class="umt-row">
                <button class="umt-btn" data-speed="0.5">0.5x</button>
                <button class="umt-btn" data-speed="1">1x</button>
                <button class="umt-btn" data-speed="2">2x</button>
                <button class="umt-btn" data-speed="3">3x</button>
                <button class="umt-btn" data-speed="5">5x</button>
                </div>
                <div class="umt-row">
                <button class="umt-btn umt-grow" id="umt-speed-apply">Apply</button>
                <button class="umt-btn" id="umt-speed-reset">Reset</button>
                </div>
                <div class="umt-row">
                <button class="umt-btn umt-grow" id="umt-speed-backward">Backward</button>
                </div>
                <div class="umt-row">
                <button class="umt-btn umt-grow" data-jump="-1h">-1h</button>
                <button class="umt-btn umt-grow" data-jump="1h">+1h</button>
                </div>
                <div class="umt-row">
                <button class="umt-btn umt-grow" data-jump="-1d">-1d</button>
                <button class="umt-btn umt-grow" data-jump="1d">+1d</button>
                </div>
                <div class="umt-row">
                <button class="umt-btn umt-grow" data-jump="-1m">-1m</button>
                <button class="umt-btn umt-grow" data-jump="1m">+1m</button>
                </div>
                <div class="umt-row">
                <button class="umt-btn umt-grow" data-jump="-1y">-1y</button>
                <button class="umt-btn umt-grow" data-jump="1y">+1y</button>
                </div>
            </div>
        </div>

        <div id="umt-status">Ready.</div>
    </div>
    `;
    shell.appendChild(root);

    const contextMenuRoot = frameDoc.createElement("div");
    contextMenuRoot.id = "umt-context-menu";
    frameDoc.documentElement.appendChild(contextMenuRoot);

    const el = {
        window: root.querySelector("#umt-window"),
        status: root.querySelector("#umt-status"),
        tabs: [...root.querySelectorAll(".umt-tab")],
        panels: [...root.querySelectorAll(".umt-panel")],

        idbDb: root.querySelector("#umt-idb-db"),
        idbStore: root.querySelector("#umt-idb-store"),
        idbSearchHost: root.querySelector("#umt-idb-search-host"),
        idbHideNonPlayerPrefs: root.querySelector("#umt-idb-hide-noncontents"),
        idbLoad: root.querySelector("#umt-idb-load"),
        idbPath: root.querySelector("#umt-idb-path"),
        idbList: root.querySelector("#umt-idb-list"),
        idbMeta: root.querySelector("#umt-idb-meta"),
        idbEditor: root.querySelector("#umt-idb-editor"),

        storageType: root.querySelector("#umt-storage-type"),
        storageSearchHost: root.querySelector("#umt-storage-search-host"),
        storageLoad: root.querySelector("#umt-storage-load"),
        storageList: root.querySelector("#umt-storage-list"),

        speedRange: root.querySelector("#umt-speed-range"),
        speedFill: root.querySelector("#umt-speed-fill"),
        speedLabel: root.querySelector("#umt-speed-label"),
        speedApply: root.querySelector("#umt-speed-apply"),
        speedReset: root.querySelector("#umt-speed-reset"),
        speedBackward: root.querySelector("#umt-speed-backward"),

        refresh: root.querySelector("#umt-refresh"),
        minimize: root.querySelector("#umt-minimize"),
        header: root.querySelector("#umt-header"),
        contextMenu: contextMenuRoot
    };

    function setStatus(msg) {
        el.status.textContent = msg;
    }

    function createIsolatedControl(options = {}) {
        const {
            tagName = "textarea",
            hostClassName = "",
            className = "",
            type = "",
            placeholder = "",
            value = "",
            readOnly = false,
            spellcheck = false,
            minHeight = ""
        } = options;

        const host = frameDoc.createElement("div");
        host.className = hostClassName;
        host.style.width = "100%";

        const shadow = host.attachShadow({ mode: "open" });
        const style = frameDoc.createElement("style");
        style.textContent = `
:host{
  all:initial;
}
*,*::before,*::after{
  box-sizing:border-box;
}
.umt-control{
  width:100%;
  box-sizing:border-box;
  background:#0f1218;
  color:#f3f4f6;
  border:1px solid #2a303b;
  border-radius:6px;
  padding:6px 8px;
  outline:none;
  box-shadow:none;
  font:12px/1.4 Arial,sans-serif;
}
.umt-control:focus{
  border-color:#4b5563;
}
textarea.umt-control{
  min-height:"72px";
  resize:vertical;
  font-family:ui-monospace,SFMono-Regular,Consolas,monospace;
}
`;

        const control = frameDoc.createElement(tagName);
        control.className = `umt-control ${className}`.trim();

        if (tagName === "input" && type) control.type = type;
        if (placeholder) control.placeholder = placeholder;
        if (typeof value !== "undefined") control.value = value;
        control.readOnly = !!readOnly;
        control.spellcheck = !!spellcheck;
        if (minHeight) control.style.minHeight = minHeight;

        const stopEvents = [
            "pointerdown",
            "pointerup",
            "mousedown",
            "mouseup",
            "click",
            "dblclick",
            "keydown",
            "keyup",
            "keypress",
            "beforeinput",
            "input",
            "focusin",
            "focusout"
        ];

        for (const eventName of stopEvents) {
            control.addEventListener(eventName, (e) => {
                e.stopPropagation();
                e.stopImmediatePropagation();
            }, true);
        }

        control.addEventListener("pointerdown", () => {
            activeGuiControl = control;
            try {
                control.focus({ preventScroll: true });
            } catch {
                control.focus();
            }
        });

        control.addEventListener("focus", () => {
            activeGuiControl = control;
        });

        control.addEventListener("blur", () => {
            if (activeGuiControl === control) {
                activeGuiControl = null;
            }
        });

        shadow.appendChild(style);
        shadow.appendChild(control);

        return { host, control };
    }

    function getEventPath(event) {
        if (typeof event.composedPath === "function") {
            return event.composedPath();
        }

        const path = [];
        let current = event.target;

        while (current) {
            path.push(current);
            current = current.parentNode || current.host || null;
        }

        path.push(window);
        return path;
    }

    function isGuiTarget(target) {
        return !!(target && target instanceof Node && (target === root || root.contains(target)));
    }

    function eventCameFromGui(event) {
        return getEventPath(event).some(isGuiTarget);
    }

    function getDeepActiveElement(rootNode = document) {
        let current = rootNode && "activeElement" in rootNode ? rootNode.activeElement : null;

        while (current && current.shadowRoot && current.shadowRoot.activeElement) {
            current = current.shadowRoot.activeElement;
        }

        return current;
    }

    function isGuiActiveElement() {
        return !!getActiveGuiControl();
    }

    function getActiveGuiControl() {
        if (activeGuiControl && activeGuiControl.isConnected && isTextEditableControl(activeGuiControl)) {
            return activeGuiControl;
        }

        const active = getDeepActiveElement(document);
        return isTextEditableControl(active) ? active : null;
    }

    function isTextEditableControl(node) {
        if (!(node instanceof Element)) return false;
        if (!isGuiTarget(node)) return false;

        if (node instanceof HTMLTextAreaElement) return !node.readOnly && !node.disabled;

        if (node instanceof HTMLInputElement) {
            if (node.readOnly || node.disabled) return false;

            const type = (node.type || "text").toLowerCase();
            return ![
                "button",
                "checkbox",
                "color",
                "file",
                "hidden",
                "image",
                "radio",
                "range",
                "reset",
                "submit"
            ].includes(type);
        }

        return node.isContentEditable;
    }

    function dispatchSyntheticTextInputEvents(control, inputType, data) {
        control.dispatchEvent(new InputEvent("beforeinput", {
            bubbles: true,
            cancelable: true,
            inputType,
            data
        }));

        control.dispatchEvent(new InputEvent("input", {
            bubbles: true,
            inputType,
            data
        }));
    }

    function setControlSelection(control, start, end = start) {
        if (typeof control.setSelectionRange === "function") {
            control.setSelectionRange(start, end);
        }
    }

    function updateTextControlValue(control, nextValue, selectionStart, selectionEnd = selectionStart, inputType = "insertText", data = null) {
        const valueSetter = control instanceof HTMLTextAreaElement
            ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set
            : Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

        if (valueSetter) {
            valueSetter.call(control, nextValue);
        } else {
            control.value = nextValue;
        }

        setControlSelection(control, selectionStart, selectionEnd);
        dispatchSyntheticTextInputEvents(control, inputType, data);
    }

    function insertTextIntoControl(control, text) {
        const value = control.value ?? "";
        const start = control.selectionStart ?? value.length;
        const end = control.selectionEnd ?? start;
        const nextValue = value.slice(0, start) + text + value.slice(end);
        const caret = start + text.length;
        updateTextControlValue(control, nextValue, caret, caret, "insertText", text);
    }

    function deleteSelectionOrBackward(control) {
        const value = control.value ?? "";
        const start = control.selectionStart ?? value.length;
        const end = control.selectionEnd ?? start;

        if (start !== end) {
            const nextValue = value.slice(0, start) + value.slice(end);
            updateTextControlValue(control, nextValue, start, start, "deleteContentBackward", null);
            return;
        }

        if (start <= 0) return;
        const nextValue = value.slice(0, start - 1) + value.slice(end);
        updateTextControlValue(control, nextValue, start - 1, start - 1, "deleteContentBackward", null);
    }

    function deleteSelectionOrForward(control) {
        const value = control.value ?? "";
        const start = control.selectionStart ?? value.length;
        const end = control.selectionEnd ?? start;

        if (start !== end) {
            const nextValue = value.slice(0, start) + value.slice(end);
            updateTextControlValue(control, nextValue, start, start, "deleteContentForward", null);
            return;
        }

        if (start >= value.length) return;
        const nextValue = value.slice(0, start) + value.slice(start + 1);
        updateTextControlValue(control, nextValue, start, start, "deleteContentForward", null);
    }

    function moveControlCaret(control, nextStart, nextEnd = nextStart) {
        setControlSelection(control, nextStart, nextEnd);
        control.dispatchEvent(new Event("select", { bubbles: true }));
    }

    function handleSyntheticTextControlKeydown(event) {
        const control = getActiveGuiControl();
        if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) return false;
        if (!isTextEditableControl(control)) return false;
        if (event.isComposing) return false;

        const value = control.value ?? "";
        const start = control.selectionStart ?? value.length;
        const end = control.selectionEnd ?? start;
        const hasModifier = event.ctrlKey || event.metaKey || event.altKey;

        if ((event.ctrlKey || event.metaKey) && !event.altKey) {
            const key = event.key.toLowerCase();

            if (key === "a") {
                moveControlCaret(control, 0, value.length);
                return true;
            }

            if (key === "c" || key === "x" || key === "z" || key === "y") {
                return false;
            }
        }

        switch (event.key) {
            case "Backspace":
                deleteSelectionOrBackward(control);
                return true;
            case "Delete":
                deleteSelectionOrForward(control);
                return true;
            case "Enter":
                if (control instanceof HTMLTextAreaElement) {
                    insertTextIntoControl(control, "\n");
                    return true;
                }
                return false;
            case "Tab":
                insertTextIntoControl(control, "\t");
                return true;
            case "ArrowLeft": {
                const next = hasModifier ? 0 : Math.max(0, (start === end ? start : Math.min(start, end)) - 1);
                if (event.shiftKey) moveControlCaret(control, next, end);
                else moveControlCaret(control, next, next);
                return true;
            }
            case "ArrowRight": {
                const next = hasModifier ? value.length : Math.min(value.length, (start === end ? end : Math.max(start, end)) + 1);
                if (event.shiftKey) moveControlCaret(control, start, next);
                else moveControlCaret(control, next, next);
                return true;
            }
            case "Home":
                if (event.shiftKey) moveControlCaret(control, 0, end);
                else moveControlCaret(control, 0, 0);
                return true;
            case "End":
                if (event.shiftKey) moveControlCaret(control, start, value.length);
                else moveControlCaret(control, value.length, value.length);
                return true;
        }

        if (hasModifier) return false;

        if (event.key.length === 1) {
            insertTextIntoControl(control, event.key);
            return true;
        }

        return false;
    }

    function isEditableGuiEvent(event) {
        return getEventPath(event).some((node) => {
            if (!(node instanceof Element)) return false;
            if (!isGuiTarget(node)) return false;
            return !!node.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']");
        });
    }

    function shouldBypassKeyboardListener(target, eventType) {
        if (!/^(?:key(?:down|up|press)|beforeinput|input|paste|cut)$/.test(eventType)) {
            return false;
        }

        if (
            target !== window &&
            target !== document &&
            target !== document.documentElement &&
            target !== document.body
        ) {
            return false;
        }

        return true;
    }

    function getWrappedListener(target, type, listener, options) {
        if (!listener) return listener;

        let perListener = wrappedListenerMap.get(listener);
        if (!perListener) {
            perListener = new Map();
            wrappedListenerMap.set(listener, perListener);
        }

        const capture = typeof options === "boolean" ? options : !!(options && options.capture);
        const key = `${type}:${capture ? 1 : 0}:${target === window ? "window" : target === document ? "document" : target === document.documentElement ? "documentElement" : target === document.body ? "body" : "other"}`;

        if (perListener.has(key)) {
            return perListener.get(key);
        }

        const wrapped = typeof listener === "function"
            ? function (event) {
                if (isGuiActiveElement() || isEditableGuiEvent(event)) return;
                return listener.call(this, event);
            }
            : {
                handleEvent(event) {
                    if (isGuiActiveElement() || isEditableGuiEvent(event)) return;
                    return listener.handleEvent.call(this, event);
                }
            };

        perListener.set(key, wrapped);
        return wrapped;
    }

    function installKeyboardListenerShield() {
        EventTarget.prototype.addEventListener = function (type, listener, options) {
            if (shouldBypassKeyboardListener(this, String(type))) {
                const wrapped = getWrappedListener(this, String(type), listener, options);
                return originalEventTargetAddEventListener.call(this, type, wrapped, options);
            }

            return originalEventTargetAddEventListener.call(this, type, listener, options);
        };

        EventTarget.prototype.removeEventListener = function (type, listener, options) {
            if (shouldBypassKeyboardListener(this, String(type)) && listener) {
                const wrapped = getWrappedListener(this, String(type), listener, options);
                return originalEventTargetRemoveEventListener.call(this, type, wrapped, options);
            }

            return originalEventTargetRemoveEventListener.call(this, type, listener, options);
        };
    }

    function installSyntheticTypingFallback() {
        window.addEventListener("keydown", (event) => {
            if (!isGuiActiveElement()) return;
            if (!handleSyntheticTextControlKeydown(event)) return;

            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
        }, true);
    }

    const idbSearchControl = createIsolatedControl({
        tagName: "input",
        placeholder: "Filter paths / keys"
    });
    el.idbSearchHost.appendChild(idbSearchControl.host);
    el.idbSearch = idbSearchControl.control;

    const storageSearchControl = createIsolatedControl({
        tagName: "input",
        placeholder: "Filter keys"
    });
    el.storageSearchHost.appendChild(storageSearchControl.host);
    el.storageSearch = storageSearchControl.control;

    function hideContextMenu() {
        el.contextMenu.style.display = "none";
        el.contextMenu.innerHTML = "";
    }

    function openContextMenu(items, clientX, clientY) {
        el.contextMenu.innerHTML = "";

        for (const item of items) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "umt-menu-btn";
            button.textContent = item.label;
            button.addEventListener("click", async (e) => {
                e.preventDefault();
                e.stopPropagation();
                hideContextMenu();
                await item.action();
            });
            el.contextMenu.appendChild(button);
        }

        el.contextMenu.style.display = "block";

        const menuRect = el.contextMenu.getBoundingClientRect();
        const maxX = Math.max(8, window.innerWidth - menuRect.width - 8);
        const maxY = Math.max(8, window.innerHeight - menuRect.height - 8);

        el.contextMenu.style.left = Math.min(clientX, maxX) + "px";
        el.contextMenu.style.top = Math.min(clientY, maxY) + "px";
    }

    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = String(filename || "export.bin");
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    async function pickFile() {
        return new Promise((resolve) => {
            const input = document.createElement("input");
            input.type = "file";
            input.style.display = "none";
            document.body.appendChild(input);

            input.addEventListener("change", () => {
                const file = input.files && input.files[0] ? input.files[0] : null;
                input.remove();
                resolve(file);
            }, { once: true });

            input.addEventListener("cancel", () => {
                input.remove();
                resolve(null);
            }, { once: true });

            input.click();
        });
    }

    async function exportIdbEntryToFile(key) {
        const entry = await getEntry(key, state.currentDbName, state.currentStoreName);
        const analyzed = analyzeEntry(key, entry);

        if (analyzed.bytes) {
            downloadBlob(new Blob([analyzed.bytes], { type: "application/octet-stream" }), String(key));
            return;
        }

        if (typeof entry === "string") {
            downloadBlob(new Blob([entry], { type: "text/plain;charset=utf-8" }), String(key));
            return;
        }

        if (entry && typeof entry === "object") {
            downloadBlob(new Blob([JSON.stringify(entry, null, 2)], { type: "application/json;charset=utf-8" }), String(key));
            return;
        }

        downloadBlob(new Blob([String(entry ?? "")], { type: "text/plain;charset=utf-8" }), String(key));
    }

    async function importIdbEntryFromFile(key) {
        const file = await pickFile();
        if (!file) return false;

        const [bytes, originalEntry] = await Promise.all([
            file.arrayBuffer(),
            getEntry(key, state.currentDbName, state.currentStoreName)
        ]);

        const rawBytes = new Uint8Array(bytes);
        let newValue = originalEntry != null
            ? reencodeLikeOriginal(originalEntry, rawBytes)
            : new Uint8Array(rawBytes);

        if (newValue && newValue.contents) {
            newValue.timestamp = new Date();
        }

        await putEntry(key, newValue, state.currentDbName, state.currentStoreName);
        protectIdbKey(state.currentDbName, state.currentStoreName, key);

        if (String(state.selectedIdbKey) === String(key)) {
            await selectIdbEntry(key);
            await renderIdbExplorerEditor();
        }

        await renderIdbExplorer();
        return true;
    }

    function clampShellToViewport() {
        const maxX = Math.max(0, window.innerWidth - shell.offsetWidth);
        const maxY = Math.max(0, window.innerHeight - shell.offsetHeight);

        const left = parseFloat(shell.style.left);
        const top = parseFloat(shell.style.top);

        const nextLeft = Number.isFinite(left) ? Math.max(0, Math.min(left, maxX)) : maxX;
        const nextTop = Number.isFinite(top) ? Math.max(0, Math.min(top, maxY)) : 12;

        shell.style.left = nextLeft + "px";
        shell.style.top = nextTop + "px";
        shell.style.right = "auto";
    }

    function switchTab(tab) {
        state.activeTab = tab;
        el.tabs.forEach(btn => btn.classList.toggle("active", btn.dataset.tab === tab));
        el.panels.forEach(p => p.classList.toggle("active", p.dataset.panel === tab));
    }

    function setMinimized(v) {
        state.minimized = v;

        const tabs = root.querySelector("#umt-tabs");
        const body = root.querySelector("#umt-body");
        const status = root.querySelector("#umt-status");

        tabs.style.display = v ? "none" : "";
        body.style.display = v ? "none" : "";
        status.style.display = v ? "none" : "";

        shell.style.width = v ? "220px" : "340px";
        shell.style.height = v ? "42px" : "min(85vh, 700px)";

        el.minimize.textContent = v ? "+" : "_";
        requestAnimationFrame(clampShellToViewport);
    }

    function updateSpeedometer() {
        const min = parseFloat(el.speedRange.min);
        const max = parseFloat(el.speedRange.max);
        const value = Math.abs(parseFloat(multiplier));
        const pct = Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100));
        el.speedFill.style.width = pct + "%";
        el.speedLabel.textContent = value.toFixed(2) + "x" + (multiplier < 0 ? " backward" : "");
        el.speedRange.value = String(value);
        if (el.speedBackward) {
            el.speedBackward.textContent = multiplier < 0 ? "Forward" : "Backward";
        }
    }

    function fillSelect(select, values, current) {
        select.innerHTML = "";
        for (const value of values) {
            const opt = frameDoc.createElement("option");
            opt.value = value;
            opt.textContent = value;
            opt.selected = value === current;
            select.appendChild(opt);
        }
    }

    async function renderIdbExplorer() {
        try {
            await loadIdbExplorer();
            el.idbHideNonPlayerPrefs.checked = !!state.hideIdbNonPlayerPrefs;

            fillSelect(el.idbDb, state.idbDatabases.map(x => x.name), state.currentDbName);

            const stores = await listObjectStores(state.currentDbName);
            fillSelect(el.idbStore, stores, state.currentStoreName);

            const filter = el.idbSearch.value.trim().toLowerCase();
            const entries = state.idbEntries.filter(e => {
            if (state.hideIdbNonPlayerPrefs && !isPlayerPrefsEntry(e)) {
                return false;
            }

            if (!filter) return true;
            return String(e.key).toLowerCase().includes(filter);
        });

            if (
                state.selectedIdbKey &&
                !entries.some(e => String(e.key) === String(state.selectedIdbKey))
            ) {
                state.selectedIdbKey = null;
                state.selectedIdbEntry = null;
                state.selectedIdbBytes = null;
                state.selectedIdbParsed = null;
            }

            el.idbPath.textContent = `DB: ${state.currentDbName} | Store: ${state.currentStoreName} | ${entries.length} item(s)`;
            el.idbList.innerHTML = "";

            if (!entries.length) {
                el.idbList.innerHTML = `<div class="umt-item">No matching entries</div>`;
            } else {
                for (const item of entries) {
                    const row = frameDoc.createElement("div");
                    row.className = "umt-item";
                    row.style.cursor = "pointer";
                    row.style.background = String(item.key) === String(state.selectedIdbKey) ? "#171d28" : "";

                    const keyEl = frameDoc.createElement("div");
                    keyEl.className = "umt-key";
                    keyEl.textContent = String(item.key);

                    row.appendChild(keyEl);

                    bindPress(row, async () => {
                        try {
                            hideContextMenu();
                            await selectIdbEntry(item.key);
                            await renderIdbExplorerEditor();
                            await renderIdbExplorer();
                            setStatus("Opened: " + item.key);
                        } catch (err) {
                            console.error(err);
                            setStatus("Open failed: " + err.message);
                        }
                    });

                    row.addEventListener("contextmenu", (e) => {
                        e.preventDefault();
                        e.stopPropagation();

                        openContextMenu([
                            {
                                label: "Export as file",
                                action: async () => {
                                    try {
                                        await exportIdbEntryToFile(item.key);
                                        setStatus("Exported file: " + item.key);
                                    } catch (err) {
                                        console.error(err);
                                        setStatus("Export failed: " + err.message);
                                    }
                                }
                            },
                            {
                                label: "Import from file",
                                action: async () => {
                                    try {
                                        const changed = await importIdbEntryFromFile(item.key);
                                        if (changed) {
                                            setStatus("Imported file into: " + item.key);
                                        } else {
                                            setStatus("Import cancelled");
                                        }
                                    } catch (err) {
                                        console.error(err);
                                        setStatus("Import failed: " + err.message);
                                    }
                                }
                            }
                        ], e.clientX, e.clientY);
                    }, true);

                    el.idbList.appendChild(row);
                }
            }

            if (state.selectedIdbKey) {
                await renderIdbExplorerEditor();
            } else {
                el.idbMeta.textContent = "No file selected";
                el.idbEditor.innerHTML = `<div class="umt-item">Select a file from the left.</div>`;
            }

            setStatus("Loaded IndexedDB explorer");
        } catch (err) {
            console.error(err);
            el.idbPath.textContent = "Path: load failed";
            el.idbList.innerHTML = `<div class="umt-item">${escapeHtml(err.message)}</div>`;
            el.idbEditor.innerHTML = "";
            el.idbMeta.textContent = "Error";
            setStatus("IndexedDB load failed");
        }
    }

    async function renderIdbExplorerEditor() {
        el.idbEditor.innerHTML = "";

        if (!state.selectedIdbKey) {
            el.idbMeta.textContent = "No file selected";
            el.idbEditor.innerHTML = `<div class="umt-item">Select a file from the left.</div>`;
            return;
        }

        const key = state.selectedIdbKey;
        const entry = state.selectedIdbEntry;
        const analyzed = analyzeEntry(key, entry);

        state.selectedIdbBytes = analyzed.bytes;
        state.selectedIdbParsed = analyzed.parsed;
        state.selectedIdbMode = analyzed.mode;

        const size = analyzed.bytes ? analyzed.bytes.length : 0;
        el.idbMeta.textContent = `Selected: ${key} | Mode: ${analyzed.mode} | Size: ${size} bytes`;

        if (analyzed.mode === "playerprefs" && analyzed.parsed) {
            const wrap = frameDoc.createElement("div");
            wrap.className = "umt-col";

            for (const item of analyzed.parsed.entries) {
                const row = frameDoc.createElement("div");
                row.className = "umt-item";

                const keyEl = frameDoc.createElement("div");
                keyEl.className = "umt-key";
                keyEl.textContent = item.key;

                const valueField = createIsolatedControl({
                    tagName: "textarea",
                    hostClassName: "umt-inline-editor",
                    value: String(item.value),
                    spellcheck: false,
                    readOnly: item.editable === false
                });
                const valueEl = valueField.control;

                const btnWrap = frameDoc.createElement("div");
                btnWrap.className = "umt-actions";

                const saveBtn = frameDoc.createElement("button");
                saveBtn.className = "umt-btn";
                saveBtn.textContent = item.editable === false ? "Raw only" : "Save";
                saveBtn.disabled = item.editable === false;

                if (item.editable !== false) {
                    bindPress(saveBtn, async () => {
                        let newValue = valueEl.value;

                        if (item.type === "int32" && /^-?\d+$/.test(newValue.trim())) {
                            newValue = Number(newValue.trim());
                        } else if (item.type === "float32" && /^-?\d+(\.\d+)?$/.test(newValue.trim())) {
                            newValue = Number(newValue.trim());
                        }

                        try {
                            await setOne(item.key, newValue);
                            await renderIdbExplorerEditor();
                            await renderIdbExplorer();
                            setStatus("Saved PlayerPrefs key: " + item.key);
                        } catch (err) {
                            console.error(err);
                            setStatus("Save failed: " + err.message);
                        }
                    });
                }

                row.appendChild(keyEl);

                if (item.error) {
                    const noteEl = frameDoc.createElement("div");
                    noteEl.className = "umt-note";
                    noteEl.textContent = item.error;
                    row.appendChild(noteEl);
                }

                row.appendChild(valueField.host);
                btnWrap.appendChild(saveBtn);
                row.appendChild(btnWrap);
                wrap.appendChild(row);
            }

            el.idbEditor.appendChild(wrap);
            return;
        }

        if (analyzed.mode === "json" && analyzed.parsed) {
            const wrap = frameDoc.createElement("div");
            wrap.className = "umt-col";

            const entries = analyzed.parsed.isArray
                ? analyzed.parsed.value.map((value, index) => ({ key: String(index), value }))
                : Object.entries(analyzed.parsed.value).map(([jsonKey, value]) => ({ key: jsonKey, value }));

            for (const item of entries) {
                const row = frameDoc.createElement("div");
                row.className = "umt-item";

                const keyEl = frameDoc.createElement("div");
                keyEl.className = "umt-key";
                keyEl.textContent = item.key;

                const valueField = createIsolatedControl({
                    tagName: "textarea",
                    hostClassName: "umt-inline-editor",
                    value: formatJsonValue(item.value),
                    spellcheck: false
                });
                const valueEl = valueField.control;

                const btnWrap = frameDoc.createElement("div");
                btnWrap.className = "umt-actions";

                const saveBtn = frameDoc.createElement("button");
                saveBtn.className = "umt-btn";
                saveBtn.textContent = "Save";

                bindPress(saveBtn, async () => {
                    try {
                        await setSelectedIdbJsonValue(item.key, valueEl.value);
                        await renderIdbExplorerEditor();
                        await renderIdbExplorer();
                        setStatus("Saved JSON key: " + item.key);
                    } catch (err) {
                        console.error(err);
                        setStatus("Save failed: " + err.message);
                    }
                });

                row.appendChild(keyEl);
                row.appendChild(valueField.host);
                btnWrap.appendChild(saveBtn);
                row.appendChild(btnWrap);
                wrap.appendChild(row);
            }

            el.idbEditor.appendChild(wrap);
            return;
        }

        if (analyzed.mode === "tres" && analyzed.parsed) {
            const wrap = frameDoc.createElement("div");
            wrap.className = "umt-col";

            for (const item of analyzed.parsed.entries) {
                const row = frameDoc.createElement("div");
                row.className = "umt-item";

                const keyEl = frameDoc.createElement("div");
                keyEl.className = "umt-key";
                keyEl.textContent = item.key;

                const valueField = createIsolatedControl({
                    tagName: "textarea",
                    hostClassName: "umt-inline-editor",
                    value: formatTresValue(item.value),
                    spellcheck: false,
                    readOnly: item.editable === false
                });
                const valueEl = valueField.control;

                const btnWrap = frameDoc.createElement("div");
                btnWrap.className = "umt-actions";

                const saveBtn = frameDoc.createElement("button");
                saveBtn.className = "umt-btn";
                saveBtn.textContent = item.editable === false ? "Raw only" : "Save";
                saveBtn.disabled = item.editable === false;

                if (item.editable !== false) {
                    bindPress(saveBtn, async () => {
                        try {
                            await setSelectedIdbTresValue(item.key, valueEl.value);
                            await renderIdbExplorerEditor();
                            await renderIdbExplorer();
                            setStatus("Saved .tres key: " + item.key);
                        } catch (err) {
                            console.error(err);
                            setStatus("Save failed: " + err.message);
                        }
                    });
                }

                row.appendChild(keyEl);

                if (item.error) {
                    const noteEl = frameDoc.createElement("div");
                    noteEl.className = "umt-note";
                    noteEl.textContent = item.error;
                    row.appendChild(noteEl);
                }

                row.appendChild(valueField.host);
                btnWrap.appendChild(saveBtn);
                row.appendChild(btnWrap);
                wrap.appendChild(row);
            }

            el.idbEditor.appendChild(wrap);
            return;
        }

        const editorField = createIsolatedControl({
            tagName: "textarea",
            value: analyzed.text || "",
            spellcheck: false,
            minHeight: "260px"
        });
        const editor = editorField.control;

        const btnWrap = frameDoc.createElement("div");
        btnWrap.className = "umt-actions";
        btnWrap.style.marginTop = "8px";

        const saveBtn = frameDoc.createElement("button");
        saveBtn.className = "umt-btn";
        saveBtn.textContent = analyzed.mode === "hex" ? "Save hex" : "Save text";

        const reloadBtn = frameDoc.createElement("button");
        reloadBtn.className = "umt-btn";
        reloadBtn.textContent = "Reload";

        const b64Btn = frameDoc.createElement("button");
        b64Btn.className = "umt-btn";
        b64Btn.textContent = "Copy base64";

        bindPress(saveBtn, async () => {
            try {
                await saveSelectedIdbText(editor.value);
                await renderIdbExplorerEditor();
                await renderIdbExplorer();
                setStatus("Saved file: " + key);
            } catch (err) {
                console.error(err);
                setStatus("Save failed: " + err.message);
            }
        });

        bindPress(reloadBtn, async () => {
            try {
                await selectIdbEntry(key);
                await renderIdbExplorerEditor();
                setStatus("Reloaded: " + key);
            } catch (err) {
                console.error(err);
                setStatus("Reload failed: " + err.message);
            }
        });

        bindPress(b64Btn, async () => {
            try {
                const dumped = await dumpSelectedFileBase64();
                await navigator.clipboard.writeText(dumped.base64);
                setStatus("Copied base64 for: " + dumped.path);
            } catch (err) {
                console.error(err);
                setStatus("Base64 copy failed: " + err.message);
            }
        });

        btnWrap.appendChild(saveBtn);
        btnWrap.appendChild(reloadBtn);
        btnWrap.appendChild(b64Btn);

        el.idbEditor.appendChild(editorField.host);
        el.idbEditor.appendChild(btnWrap);
    }

    function renderStorageList() {
        el.storageList.innerHTML = "";
        state.currentStorageType = el.storageType.value;
        const filter = el.storageSearch.value.trim().toLowerCase();
        const items = listStorage(state.currentStorageType).filter(x =>
            !filter ||
            x.key.toLowerCase().includes(filter) ||
            String(x.value).toLowerCase().includes(filter)
        );

        for (const item of items) {
            const row = frameDoc.createElement("div");
            row.className = "umt-item";

            const keyEl = frameDoc.createElement("div");
            keyEl.className = "umt-key";
            keyEl.textContent = item.key;

            row.appendChild(keyEl);

            const parsedJson = tryParseJsonText(item.value ?? "");

            if (parsedJson) {
                const jsonEntries = parsedJson.isArray
                    ? parsedJson.value.map((value, index) => ({ key: String(index), value }))
                    : Object.entries(parsedJson.value).map(([jsonKey, value]) => ({ key: jsonKey, value }));

                for (const jsonItem of jsonEntries) {
                    const childKeyEl = frameDoc.createElement("div");
                    childKeyEl.className = "umt-note";
                    childKeyEl.textContent = jsonItem.key;

                    const valueField = createIsolatedControl({
                        tagName: "textarea",
                        hostClassName: "umt-inline-editor",
                        value: formatJsonValue(jsonItem.value),
                        spellcheck: false
                    });
                    const valueEl = valueField.control;

                    const btnWrap = frameDoc.createElement("div");
                    btnWrap.className = "umt-actions";

                    const saveBtn = frameDoc.createElement("button");
                    saveBtn.className = "umt-btn";
                    saveBtn.textContent = "Set";
                    bindPress(saveBtn, () => {
                        try {
                            setStorageJsonValue(state.currentStorageType, item.key, jsonItem.key, valueEl.value);
                            renderStorageList();
                            setStatus(`Saved ${state.currentStorageType}Storage JSON key: ${item.key}.${jsonItem.key}`);
                        } catch (err) {
                            console.error(err);
                            setStatus("Storage save failed: " + err.message);
                        }
                    });

                    btnWrap.appendChild(saveBtn);
                    row.appendChild(childKeyEl);
                    row.appendChild(valueField.host);
                    row.appendChild(btnWrap);
                }
            } else {
                const valueField = createIsolatedControl({
                    tagName: "textarea",
                    hostClassName: "umt-inline-editor",
                    value: item.value ?? "",
                    spellcheck: false
                });
                const valueEl = valueField.control;

                const btnWrap = frameDoc.createElement("div");
                btnWrap.className = "umt-actions";

                const saveBtn = frameDoc.createElement("button");
                saveBtn.className = "umt-btn";
                saveBtn.textContent = "Set";
                bindPress(saveBtn, () => {
                    try {
                        setStorageValue(state.currentStorageType, item.key, valueEl.value);
                        setStatus(`Saved ${state.currentStorageType}Storage key: ${item.key}`);
                    } catch (err) {
                        console.error(err);
                        setStatus("Storage save failed: " + err.message);
                    }
                });

                btnWrap.appendChild(saveBtn);
                row.appendChild(valueField.host);
                row.appendChild(btnWrap);
            }

            const delBtnWrap = frameDoc.createElement("div");
            delBtnWrap.className = "umt-actions";

            const delBtn = frameDoc.createElement("button");
            delBtn.className = "umt-btn";
            delBtn.textContent = "Delete";
            bindPress(delBtn, () => {
                try {
                    deleteStorageValue(state.currentStorageType, item.key);
                    row.remove();
                    setStatus(`Deleted ${state.currentStorageType}Storage key: ${item.key}`);
                } catch (err) {
                    console.error(err);
                    setStatus("Storage delete failed: " + err.message);
                }
            });

            delBtnWrap.appendChild(delBtn);
            row.appendChild(delBtnWrap);
            el.storageList.appendChild(row);
        }

        if (!el.storageList.childElementCount) {
            el.storageList.innerHTML = `<div class="umt-item">No matching storage entries</div>`;
            return;
        }

        setStatus(`Loaded ${state.currentStorageType}Storage`);
    }

    function escapeHtml(str) {
        return String(str).replace(/[&<>"']/g, s => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[s]);
    }

    async function doRefresh() {
        try {
            if (state.activeTab === "idb") await renderIdbExplorer();
            if (state.activeTab === "storage") renderStorageList();
            if (state.activeTab === "speed") updateSpeedometer();
        } catch (err) {
            console.error(err);
            setStatus("Refresh failed: " + err.message);
        }
    }

    /* -----------------------------
       Events
    ----------------------------- */

    function bindPress(node, handler) {
        if (!node) return;

        node.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            handler(e);
        }, true);

        node.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopImmediatePropagation();
        }, true);
    }

    el.tabs.forEach(btn => bindPress(btn, () => switchTab(btn.dataset.tab)));
    bindPress(el.minimize, () => setMinimized(!state.minimized));
    bindPress(el.refresh, () => doRefresh());

    document.addEventListener("pointerdown", (e) => {
        if (!el.contextMenu.contains(e.target)) {
            hideContextMenu();
        }
    }, true);

    window.addEventListener("blur", hideContextMenu);
    window.addEventListener("resize", hideContextMenu);
    document.addEventListener("contextmenu", (e) => {
        const target = e.target instanceof Element ? e.target : null;
        if (!el.contextMenu.contains(e.target) && !(target && target.closest("#umt-idb-list"))) {
            hideContextMenu();
        }
    }, true);

    bindPress(el.idbLoad, async () => {
        state.currentDbName = el.idbDb.value;
        state.currentStoreName = el.idbStore.value;
        state.selectedIdbKey = null;
        await renderIdbExplorer();
    });

    el.idbDb.addEventListener("change", async () => {
        try {
            state.currentDbName = el.idbDb.value;
            const stores = await listObjectStores(state.currentDbName);
            state.currentStoreName = stores[0] || "";
            state.selectedIdbKey = null;
            await renderIdbExplorer();
        } catch (err) {
            console.error(err);
            setStatus("DB switch failed: " + err.message);
        }
    });

    el.idbStore.addEventListener("change", async () => {
        try {
            state.currentStoreName = el.idbStore.value;
            state.selectedIdbKey = null;
            await renderIdbExplorer();
        } catch (err) {
            console.error(err);
            setStatus("Store switch failed: " + err.message);
        }
    });

    el.idbSearch.addEventListener("input", renderIdbExplorer);

    el.idbHideNonPlayerPrefs.addEventListener("change", () => {
        state.hideIdbNonPlayerPrefs = el.idbHideNonPlayerPrefs.checked;
        renderIdbExplorer();
    });

    el.storageType.addEventListener("change", renderStorageList);
    bindPress(el.storageLoad, () => renderStorageList());
    el.storageSearch.addEventListener("input", renderStorageList);

    el.speedRange.addEventListener("input", () => {
        multiplier = parseFloat(el.speedRange.value);
        updateSpeedometer();
    });

    root.querySelectorAll("[data-speed]").forEach(btn => {
        bindPress(btn, () => {
            multiplier = parseFloat(btn.dataset.speed);
            updateSpeedometer();
        });
    });

    bindPress(el.speedApply, () => setGameSpeed(multiplier));
    bindPress(el.speedReset, () => setGameSpeed(1));
    bindPress(el.speedBackward, () => toggleBackwardSpeed());
    root.querySelectorAll("[data-jump]").forEach(btn => {
        bindPress(btn, () => {
            const jump = btn.dataset.jump;
            if (jump === "-1h") adjustTimeOffsetByMs(-60 * 60 * 1000, "1 hour");
            if (jump === "1h") adjustTimeOffsetByMs(60 * 60 * 1000, "1 hour");
            if (jump === "-1d") adjustTimeOffsetByMs(-24 * 60 * 60 * 1000, "1 day");
            if (jump === "1d") adjustTimeOffsetByMs(24 * 60 * 60 * 1000, "1 day");
            if (jump === "-1m") adjustTimeOffsetByCalendar("month", -1);
            if (jump === "1m") adjustTimeOffsetByCalendar("month", 1);
            if (jump === "-1y") adjustTimeOffsetByCalendar("year", -1);
            if (jump === "1y") adjustTimeOffsetByCalendar("year", 1);
        });
    });

    installKeyboardListenerShield();
    installSyntheticTypingFallback();

    /* -----------------------------
       Dragging
    ----------------------------- */

    (function makeDraggable() {
        let dragging = false;
        let grabOffsetX = 0;
        let grabOffsetY = 0;

        function clamp(v, min, max) {
            return Math.max(min, Math.min(max, v));
        }

        function onMove(e) {
            if (!dragging) return;

            const maxX = window.innerWidth - shell.offsetWidth;
            const maxY = window.innerHeight - shell.offsetHeight;

            const x = clamp(e.clientX - grabOffsetX, 0, Math.max(0, maxX));
            const y = clamp(e.clientY - grabOffsetY, 0, Math.max(0, maxY));

            shell.style.left = x + "px";
            shell.style.top = y + "px";
            shell.style.right = "auto";

            e.preventDefault();
        }

        function endDrag() {
            if (!dragging) return;
            dragging = false;

            window.removeEventListener("mousemove", onMove, true);
            window.removeEventListener("mouseup", endDrag, true);
            window.removeEventListener("blur", endDrag, true);
        }

        el.header.addEventListener("mousedown", (e) => {
            if (e.target.closest("button, input, textarea, select")) return;

            const rect = shell.getBoundingClientRect();

            // Offset of cursor inside the shell
            grabOffsetX = e.clientX - rect.left;
            grabOffsetY = e.clientY - rect.top;

            dragging = true;

            window.addEventListener("mousemove", onMove, true);
            window.addEventListener("mouseup", endDrag, true);
            window.addEventListener("blur", endDrag, true);

            e.preventDefault();
        }, true);
    })();

    window.addEventListener("resize", () => {
        requestAnimationFrame(clampShellToViewport);
    });

    /* -----------------------------
       Public helpers
    ----------------------------- */

    window.pokiTool = {
        refresh: doRefresh,

        listIndexedDatabases,
        listObjectStores,
        getAllEntries,
        getEntry,
        putEntry,
        selectIdbEntry,
        dumpSelectedFileBase64,

        setPlayerPrefs,
        setOne,

        listStorage,
        setStorageValue,
        deleteStorageValue,

        setGameSpeed
    };

    /* -----------------------------
       Init
    ----------------------------- */

    updateSpeedometer();
    renderStorageList();
    renderIdbExplorer();
    clampShellToViewport();
    setStatus("Ready.");
})();
