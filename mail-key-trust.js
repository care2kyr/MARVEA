/* =========================================
   MARVÉA MAIL — RECIPIENT KEY TRUST
   Step 3: explicit first-contact verification and
   strict key-change detection.

   First-use keys are pinned only after the user
   confirms an out-of-band fingerprint comparison.
   Existing pins can never be silently replaced.
   Trust is local to this account/device.
========================================= */
(() => {
  "use strict";

  const DB_NAME = "marvea_mail_trust";
  const DB_VERSION = 1;
  const STORE = "recipientPins";
  const FORMAT_VERSION = 1;
  let dbPromise = null;

  function activeUser() {
    const user = window.marveaAuth?.currentUser || null;
    if (!user?.uid) throw new Error("Sign in before checking Mail identity trust.");
    if (
      !window.marveaAccountReady ||
      !window.marveaUsernameReady ||
      window.marveaVerifiedUID !== user.uid
    ) {
      throw new Error("Your MARVÉA account is not verified yet.");
    }
    return user;
  }

  function assertSameAccount(uid) {
    if (activeUser().uid !== uid) {
      throw new Error("Account changed. Mail identity check cancelled.");
    }
  }

  function stableStringify(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${stableStringify(value[key])}`
    ).join(",")}}`;
  }

  function toBase64Url(bytes) {
    let binary = "";
    const data = new Uint8Array(bytes);
    for (let i = 0; i < data.length; i += 0x8000) {
      binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  async function fingerprintFor(bundle) {
    return toBase64Url(await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(stableStringify(bundle))
    ));
  }

  function validateIdentity(identity) {
    if (
      !identity || typeof identity.uid !== "string" || !identity.uid ||
      typeof identity.username !== "string" ||
      !/^[a-z0-9_]{3,20}$/.test(identity.username) ||
      typeof identity.fingerprint !== "string" ||
      !identity.publicBundle || identity.publicBundle.uid !== identity.uid
    ) {
      throw new Error("Recipient identity is incomplete or invalid.");
    }
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("Secure local identity storage is unavailable."));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error("Unable to open Mail trust storage."));
      };
      request.onblocked = () => {
        dbPromise = null;
        reject(new Error("Mail trust storage is busy. Close other MARVÉA tabs and retry."));
      };
    });
    return dbPromise;
  }

  function recordId(ownerUID, recipientUID) {
    return `mail-recipient-pin-v1:${ownerUID}:${recipientUID}`;
  }

  async function readPin(ownerUID, recipientUID) {
    assertSameAccount(ownerUID);
    const db = await openDB();
    assertSameAccount(ownerUID);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const request = tx.objectStore(STORE).get(recordId(ownerUID, recipientUID));
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Unable to read trusted identity."));
    });
  }

  async function writeInitialPin(ownerUID, record) {
    assertSameAccount(ownerUID);
    const db = await openDB();
    assertSameAccount(ownerUID);
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      const request = store.add(record);
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error || new Error("Unable to save trusted identity."));
      tx.onabort = () => reject(tx.error || new Error("Trust record was not saved."));
    });
  }

  async function inspect(identity) {
    const user = activeUser();
    const ownerUID = user.uid;
    validateIdentity(identity);
    if (identity.uid === ownerUID) throw new Error("You cannot pin your own account as a recipient.");

    const calculated = await fingerprintFor(identity.publicBundle);
    assertSameAccount(ownerUID);
    if (calculated !== identity.fingerprint) {
      throw new Error("Recipient fingerprint is invalid. Identity blocked.");
    }

    const pin = await readPin(ownerUID, identity.uid);
    assertSameAccount(ownerUID);
    if (!pin) {
      return { status: "first-use", trusted: false, fingerprint: calculated };
    }
    if (pin.fingerprint !== calculated) {
      return {
        status: "key-changed",
        trusted: false,
        previousFingerprint: pin.fingerprint,
        currentFingerprint: calculated
      };
    }
    return { status: "trusted", trusted: true, fingerprint: calculated, trustedAt: pin.trustedAt };
  }

  async function trustFirstUse(identity) {
    const user = activeUser();
    const ownerUID = user.uid;
    const result = await inspect(identity);
    assertSameAccount(ownerUID);

    if (result.status === "key-changed") {
      throw new Error("Recipient Mail key changed. For your safety, the new key is blocked until a secure identity recovery process is available.");
    }
    if (result.status === "trusted") return { status: "already-trusted", fingerprint: result.fingerprint };

    const record = {
      id: recordId(ownerUID, identity.uid),
      format: FORMAT_VERSION,
      ownerUID,
      recipientUID: identity.uid,
      username: identity.username,
      fingerprint: result.fingerprint,
      trustedAt: new Date().toISOString()
    };

    try {
      await writeInitialPin(ownerUID, record);
    } catch (error) {
      // A competing tab may have inserted a pin. Never overwrite it.
      const existing = await readPin(ownerUID, identity.uid);
      if (!existing || existing.fingerprint !== result.fingerprint) throw error;
    }
    assertSameAccount(ownerUID);

    const verified = await inspect(identity);
    if (verified.status !== "trusted") {
      throw new Error("Saved identity trust could not be confirmed. Recipient remains blocked.");
    }
    return { status: "trusted", fingerprint: verified.fingerprint };
  }

  async function assertTrusted(identity) {
    const result = await inspect(identity);
    if (result.status === "first-use") {
      throw new Error("Recipient is not trusted yet. Compare the fingerprint through a separate trusted channel before confirming it.");
    }
    if (result.status === "key-changed") {
      throw new Error("Recipient Mail key changed. Letter blocked until identity recovery and key rotation are completed.");
    }
    return result;
  }

  window.MARVEA_MAIL_TRUST = Object.freeze({
    inspect,
    trustFirstUse,
    assertTrusted
  });

  console.log("MARVÉA MAIL IDENTITY TRUST LOADED — first contact requires confirmation; key changes are blocked");
})();
