/* =========================================
   MARVÉA MAIL — PUBLIC KEY REGISTRY
   Step 2: publish and resolve public identities.

   Private CryptoKeys never leave IndexedDB.
   This module does NOT send or read letters.
========================================= */
(() => {
  "use strict";

  const COLLECTION = "mailKeys";
  const FORMAT_VERSION = 1;
  const KEY_VERSION = 1;

  function activeUser() {
    const user = window.marveaAuth?.currentUser || null;
    if (!user?.uid) throw new Error("Sign in before using the Mail key registry.");
    if (
      !window.marveaAccountReady ||
      !window.marveaUsernameReady ||
      window.marveaVerifiedUID !== user.uid
    ) {
      throw new Error("Your MARVÉA account is not verified yet.");
    }
    if (!window.marveaDB) throw new Error("MARVÉA database is unavailable.");
    return user;
  }

  function assertSameAccount(uid) {
    if (activeUser().uid !== uid) {
      throw new Error("Account changed. Mail registry operation cancelled.");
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
    const bytes = new TextEncoder().encode(stableStringify(bundle));
    return toBase64Url(await crypto.subtle.digest("SHA-256", bytes));
  }

  function validateBundle(bundle, uid) {
    if (
      !bundle || bundle.format !== FORMAT_VERSION ||
      bundle.keyVersion !== KEY_VERSION || bundle.uid !== uid ||
      bundle.agreement?.kty !== "EC" || bundle.agreement?.crv !== "P-256" ||
      bundle.signing?.kty !== "EC" || bundle.signing?.crv !== "P-256" ||
      typeof bundle.agreement.x !== "string" || typeof bundle.agreement.y !== "string" ||
      typeof bundle.signing.x !== "string" || typeof bundle.signing.y !== "string"
    ) {
      throw new Error("Mail public key bundle is invalid or unsupported.");
    }
  }

  async function publishMyKey() {
    const user = activeUser();
    const uid = user.uid;
    const username = String(user.displayName || "").trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      throw new Error("Your verified MARVÉA username is unavailable.");
    }

    if (!window.MARVEA_MAIL_CRYPTO) throw new Error("Mail crypto module is not loaded.");
    if (!(await window.MARVEA_MAIL_CRYPTO.hasDeviceKeys())) {
      throw new Error("Create this device's Mail keys first.");
    }
    assertSameAccount(uid);

    const identity = await window.MARVEA_MAIL_CRYPTO.getPublicIdentity();
    assertSameAccount(uid);
    validateBundle(identity.publicBundle, uid);
    const calculated = await fingerprintFor(identity.publicBundle);
    if (calculated !== identity.fingerprint) {
      throw new Error("Local Mail key fingerprint check failed.");
    }

    const ref = window.marveaDB.collection(COLLECTION).doc(uid);
    const existing = await ref.get();
    assertSameAccount(uid);

    if (existing.exists) {
      const data = existing.data() || {};
      if (
        data.uid === uid && data.fingerprint === calculated &&
        stableStringify(data.publicBundle) === stableStringify(identity.publicBundle)
      ) {
        return { status: "already-published", username, fingerprint: calculated };
      }
      throw new Error("A different Mail key is already registered for this account. Key replacement is blocked until recovery and rotation are implemented.");
    }

    await ref.set({
      format: FORMAT_VERSION,
      keyVersion: KEY_VERSION,
      uid,
      username,
      publicBundle: identity.publicBundle,
      fingerprint: calculated,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    assertSameAccount(uid);

    // Confirm the persisted record exactly matches the local public identity.
    const confirmed = await ref.get();
    assertSameAccount(uid);
    const saved = confirmed.data() || {};
    if (
      !confirmed.exists || saved.uid !== uid || saved.fingerprint !== calculated ||
      stableStringify(saved.publicBundle) !== stableStringify(identity.publicBundle)
    ) {
      throw new Error("Published Mail key could not be verified. Do not send letters.");
    }

    return { status: "published", username, fingerprint: calculated };
  }

  async function lookupByUsername(input) {
    const user = activeUser();
    const uid = user.uid;
    const username = String(input || "").trim().toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      throw new Error("Enter a valid MARVÉA username.");
    }

    const usernameDoc = await window.marveaDB.collection("usernames").doc(username).get();
    assertSameAccount(uid);
    if (!usernameDoc.exists || usernameDoc.data()?.username !== username) {
      throw new Error("MARVÉA username was not found.");
    }

    const recipientUID = usernameDoc.data()?.uid;
    if (typeof recipientUID !== "string" || !recipientUID) {
      throw new Error("Recipient account record is invalid.");
    }
    if (recipientUID === uid) throw new Error("This is your own account.");

    const keyDoc = await window.marveaDB.collection(COLLECTION).doc(recipientUID).get();
    assertSameAccount(uid);
    if (!keyDoc.exists) throw new Error("This account has not registered MARVÉA Mail keys yet.");

    const data = keyDoc.data() || {};
    if (
      data.uid !== recipientUID || data.username !== username ||
      data.format !== FORMAT_VERSION || data.keyVersion !== KEY_VERSION
    ) {
      throw new Error("Recipient Mail key record does not match the username directory.");
    }

    validateBundle(data.publicBundle, recipientUID);
    const calculated = await fingerprintFor(data.publicBundle);
    assertSameAccount(uid);
    if (calculated !== data.fingerprint) {
      throw new Error("Recipient public key fingerprint is invalid. Letter blocked.");
    }

    return {
      uid: recipientUID,
      username,
      publicBundle: data.publicBundle,
      fingerprint: calculated,
      createdAt: data.createdAt || null
    };
  }

  async function lookupByUID(inputUID) {
    const user = activeUser();
    const requesterUID = user.uid;
    const targetUID = String(inputUID || "").trim();

    if (!targetUID || targetUID.length > 128) {
      throw new Error("Sender account ID is invalid.");
    }

    const keyDoc = await window.marveaDB.collection(COLLECTION).doc(targetUID).get();
    assertSameAccount(requesterUID);
    if (!keyDoc.exists) {
      throw new Error("Sender has no registered MARVÉA Mail identity.");
    }

    const data = keyDoc.data() || {};
    const username = String(data.username || "").trim().toLowerCase();

    if (
      data.uid !== targetUID ||
      !/^[a-z0-9_]{3,20}$/.test(username) ||
      data.format !== FORMAT_VERSION ||
      data.keyVersion !== KEY_VERSION
    ) {
      throw new Error("Sender Mail key record is invalid or unsupported.");
    }

    // Confirm the public-key record still agrees with the username directory.
    const usernameDoc = await window.marveaDB.collection("usernames").doc(username).get();
    assertSameAccount(requesterUID);
    if (
      !usernameDoc.exists ||
      usernameDoc.data()?.username !== username ||
      usernameDoc.data()?.uid !== targetUID
    ) {
      throw new Error("Sender username does not match the registered account. Letter blocked.");
    }

    validateBundle(data.publicBundle, targetUID);
    const calculated = await fingerprintFor(data.publicBundle);
    assertSameAccount(requesterUID);
    if (calculated !== data.fingerprint) {
      throw new Error("Sender public key fingerprint is invalid. Letter blocked.");
    }

    return {
      uid: targetUID,
      username,
      publicBundle: data.publicBundle,
      fingerprint: calculated,
      createdAt: data.createdAt || null
    };
  }

  async function getMyStatus() {
    const user = activeUser();
    const doc = await window.marveaDB.collection(COLLECTION).doc(user.uid).get();
    assertSameAccount(user.uid);
    if (!doc.exists) return { published: false };
    const data = doc.data() || {};
    return {
      published: true,
      username: data.username || "",
      fingerprint: data.fingerprint || "",
      version: data.keyVersion || null
    };
  }

  window.MARVEA_MAIL_KEYS = Object.freeze({
    publishMyKey,
    lookupByUsername,
    lookupByUID,
    getMyStatus
  });

  console.log("MARVÉA MAIL KEY REGISTRY LOADED — sending remains disabled");
})();
