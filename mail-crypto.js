/* =========================================
   MARVÉA MAIL CRYPTO — DEVICE KEY FOUNDATION
   ECDH P-256 + HKDF-SHA-256 + AES-GCM
   ECDSA P-256 sender signatures

   IMPORTANT:
   - This module is a local cryptographic foundation.
   - It does not publish keys, deliver mail, or implement recovery.
   - Private CryptoKeys are stored in IndexedDB for this device.
   - Do not enable Firestore sending until key registration,
     key-change verification, recovery, and rules are implemented.
========================================= */
(() => {
  "use strict";

  const DB_NAME = "marvea_mail_crypto";
  const DB_VERSION = 1;
  const STORE_NAME = "deviceKeys";
  const FORMAT_VERSION = 1;
  const KEY_VERSION = 1;

  let dbPromise = null;

  function getUser() {
    const user = window.marveaAuth?.currentUser || null;
    if (!user?.uid) throw new Error("Sign in before using MARVÉA Mail.");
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
    const current = getUser();
    if (current.uid !== uid) {
      throw new Error("Account changed. Mail crypto operation cancelled.");
    }
  }

  function openDB() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error("Secure local key storage is unavailable."));
        return;
      }

      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error("Unable to open Mail key storage."));
      };
      request.onblocked = () => {
        dbPromise = null;
        reject(new Error("Mail key storage is busy. Close other MARVÉA tabs and retry."));
      };
    });

    return dbPromise;
  }

  function deviceRecordId(uid) {
    return `mail-device-v1:${uid}`;
  }

  async function readRecord(uid) {
    assertSameAccount(uid);
    const db = await openDB();
    assertSameAccount(uid);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const request = tx.objectStore(STORE_NAME).get(deviceRecordId(uid));
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Unable to read Mail keys."));
    });
  }

  async function writeRecord(uid, record) {
    assertSameAccount(uid);
    const db = await openDB();
    assertSameAccount(uid);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put({
        ...record,
        id: deviceRecordId(uid),
        uid,
        savedAt: new Date().toISOString()
      });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error("Unable to save Mail keys."));
      tx.onabort = () => reject(tx.error || new Error("Mail key save was cancelled."));
    });
  }

  function toBase64Url(bytes) {
    let binary = "";
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < data.length; i += 0x8000) {
      binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function fromBase64Url(value) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error("Invalid encoded Mail data.");
    }
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
    const binary = atob(padded);
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  }

  function stableStringify(value) {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      return `[${value.map(stableStringify).join(",")}]`;
    }
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${stableStringify(value[key])}`
    ).join(",")}}`;
  }

  async function sha256Base64Url(value) {
    const bytes = new TextEncoder().encode(value);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return toBase64Url(digest);
  }

  async function createDeviceKeys() {
    const user = getUser();
    const uid = user.uid;

    if (!crypto?.subtle) {
      throw new Error("Web Crypto is unavailable. Open MARVÉA in a secure HTTPS context.");
    }

    const existing = await readRecord(uid);
    assertSameAccount(uid);
    if (existing) {
      throw new Error("Mail keys already exist on this device. They will not be overwritten.");
    }

    const agreement = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"]
    );
    assertSameAccount(uid);

    const signing = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"]
    );
    assertSameAccount(uid);

    const agreementPublic = await crypto.subtle.exportKey("jwk", agreement.publicKey);
    const signingPublic = await crypto.subtle.exportKey("jwk", signing.publicKey);

    const publicBundle = {
      format: FORMAT_VERSION,
      keyVersion: KEY_VERSION,
      uid,
      agreement: agreementPublic,
      signing: signingPublic
    };
    const fingerprint = await sha256Base64Url(stableStringify(publicBundle));
    assertSameAccount(uid);

    await writeRecord(uid, {
      format: FORMAT_VERSION,
      keyVersion: KEY_VERSION,
      agreementPrivateKey: agreement.privateKey,
      signingPrivateKey: signing.privateKey,
      publicBundle,
      fingerprint
    });
    assertSameAccount(uid);

    return {
      publicBundle,
      fingerprint,
      created: true
    };
  }

  async function getPublicIdentity() {
    const user = getUser();
    const record = await readRecord(user.uid);
    assertSameAccount(user.uid);
    if (!record?.publicBundle || !record?.fingerprint) {
      throw new Error("This device has no MARVÉA Mail keys yet.");
    }
    return {
      publicBundle: record.publicBundle,
      fingerprint: record.fingerprint
    };
  }

  function validatePublicBundle(bundle, expectedUID) {
    if (
      !bundle ||
      bundle.format !== FORMAT_VERSION ||
      bundle.keyVersion !== KEY_VERSION ||
      bundle.uid !== expectedUID ||
      !bundle.agreement ||
      bundle.agreement.kty !== "EC" ||
      bundle.agreement.crv !== "P-256" ||
      !bundle.signing ||
      bundle.signing.kty !== "EC" ||
      bundle.signing.crv !== "P-256"
    ) {
      throw new Error("Recipient Mail public key is invalid or has an unsupported version.");
    }
  }

  async function importAgreementPublic(jwk) {
    return crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      []
    );
  }

  async function importSigningPublic(jwk) {
    return crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
  }

  async function deriveMessageKey(privateKey, publicKey, salt, info) {
    const sharedBits = await crypto.subtle.deriveBits(
      { name: "ECDH", public: publicKey },
      privateKey,
      256
    );

    const material = await crypto.subtle.importKey(
      "raw",
      sharedBits,
      "HKDF",
      false,
      ["deriveKey"]
    );

    return crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: new TextEncoder().encode(info)
      },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  function validateLetter(letter) {
    if (!letter || typeof letter !== "object" || Array.isArray(letter)) {
      throw new Error("Invalid letter content.");
    }
    const allowed = ["subject", "body", "attachments", "paper", "secretBouquet", "secretCatGift"];
    if (Object.keys(letter).some(key => !allowed.includes(key))) {
      throw new Error("Letter contains unsupported fields.");
    }
    const subject = String(letter.subject || "");
    const body = String(letter.body || "");
    if (subject.length > 100) throw new Error("Subject cannot exceed 100 characters.");
    if (!body.trim()) throw new Error("Your letter is empty.");
    if (body.length > 10000) throw new Error("Letter cannot exceed 10,000 characters.");
    if (letter.attachments !== undefined && !Array.isArray(letter.attachments)) {
      throw new Error("Invalid letter attachments.");
    }
    if ((letter.attachments || []).length > 3) {
      throw new Error("A letter can contain up to 3 attachments.");
    }
    const paperOptions = ["classic", "blush", "lavender", "blue", "sage", "rose"];
    const paper = paperOptions.includes(letter.paper) ? letter.paper : "classic";
    let secretBouquet;
    if (letter.secretBouquet !== undefined && letter.secretBouquet !== null) {
      const gift = letter.secretBouquet;
      if (!gift || typeof gift !== "object" || Array.isArray(gift)) {
        throw new Error("Invalid secret bouquet gift.");
      }

      // Version 2 carries the exact selected artwork ID used by the 15-bouquet picker.
      // Keep the version 1 format readable for older letters already sent.
      if (gift.version === 2) {
        const bouquetOptions = [
          "classic-red-roses",
          "lavender-dreams",
          "lavender-hydrangea-roses",
          "lily-rose-hydrangea",
          "pastel-garden-mix",
          "peach-pink-mix",
          "pink-lily-romance",
          "sunflower-garden",
          "white-lily-blue-hydrangea",
          "peach-rose-carnation",
          "lavender-lisianthus",
          "pink-gerbera-garden",
          "tulip-fields",
          "pink-yellow-lilies",
          "peony-hydrangea-dream"
        ];
        if (!bouquetOptions.includes(gift.bouquetId)) {
          throw new Error("Invalid secret bouquet selection.");
        }
        secretBouquet = { version: 2, bouquetId: gift.bouquetId };
      } else if (gift.version === 1 && Number.isSafeInteger(gift.seed) &&
                 gift.seed >= 1 && gift.seed <= 0xFFFFFFFF) {
        const wrapperOptions = ["cream", "blush", "lavender", "sage", "blue", "gold"];
        const flowerOptions = ["mixed", "rose", "lily", "tulip", "daisy", "peony", "carnation", "sunflower", "lavender", "baby-breath", "blossom", "white-blossom"];
        const wrapper = gift.wrapper === undefined ? "cream" : gift.wrapper;
        const flowerType = gift.flowerType === undefined ? "mixed" : gift.flowerType;
        if (!wrapperOptions.includes(wrapper)) throw new Error("Invalid secret bouquet wrapper.");
        if (!flowerOptions.includes(flowerType)) throw new Error("Invalid secret bouquet flower selection.");
        secretBouquet = { version: 1, seed: gift.seed, wrapper, flowerType };
      } else {
        throw new Error("Unsupported secret bouquet format.");
      }
    }
    let secretCatGift;
    if (letter.secretCatGift !== undefined && letter.secretCatGift !== null) {
      const gift = letter.secretCatGift;
      const catOptions = [
        "cream-pink-lilies", "gray-daisies", "orange-tulips",
        "white-blue-hydrangea", "calico-roses", "silver-lavender",
        "charcoal-bells", "cream-sunflower", "blackwhite-pink-tulips",
        "orange-heart", "orange-cake", "orange-party"
      ];
      if (!gift || typeof gift !== "object" || Array.isArray(gift) ||
          gift.version !== 1 || !catOptions.includes(gift.catId)) {
        throw new Error("Invalid secret cat gift selection.");
      }
      secretCatGift = { version: 1, catId: gift.catId };
    }
    return {
      subject: subject.trim() || "A letter for you",
      body,
      paper,
      attachments: letter.attachments || [],
      ...(secretBouquet ? { secretBouquet } : {}),
      ...(secretCatGift ? { secretCatGift } : {})
    };
  }

  async function encryptForBundle(letter, recipientBundle, allowSelf = false) {
    const user = getUser();
    const uid = user.uid;
    const content = validateLetter(letter);

    validatePublicBundle(recipientBundle, recipientBundle?.uid);
    if (recipientBundle.uid === uid && !allowSelf) {
      throw new Error("Use the self-copy workflow for a letter sent to your own account.");
    }

    const record = await readRecord(uid);
    assertSameAccount(uid);
    if (!record?.agreementPrivateKey || !record?.signingPrivateKey) {
      throw new Error("Mail keys are not initialized on this device.");
    }

    const recipientAgreementKey = await importAgreementPublic(recipientBundle.agreement);
    assertSameAccount(uid);

    const ephemeral = await crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"]
    );
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const messageKey = await deriveMessageKey(
      ephemeral.privateKey,
      recipientAgreementKey,
      salt,
      "MARVEA-MAIL-E2EE-v1"
    );

    const ephemeralPublic = await crypto.subtle.exportKey("jwk", ephemeral.publicKey);
    const envelope = {
      format: FORMAT_VERSION,
      keyVersion: KEY_VERSION,
      senderUID: uid,
      recipientUID: recipientBundle.uid,
      recipientFingerprint: await sha256Base64Url(stableStringify(recipientBundle)),
      ephemeralPublic,
      salt: toBase64Url(salt),
      iv: toBase64Url(iv),
      ciphertext: "",
      createdAt: new Date().toISOString()
    };

    const plaintext = new TextEncoder().encode(JSON.stringify(content));
    const aad = new TextEncoder().encode(stableStringify({
      format: envelope.format,
      keyVersion: envelope.keyVersion,
      senderUID: envelope.senderUID,
      recipientUID: envelope.recipientUID,
      recipientFingerprint: envelope.recipientFingerprint,
      ephemeralPublic: envelope.ephemeralPublic,
      salt: envelope.salt,
      createdAt: envelope.createdAt
    }));

    const encrypted = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
      messageKey,
      plaintext
    );
    assertSameAccount(uid);

    envelope.ciphertext = toBase64Url(encrypted);
    const signedData = new TextEncoder().encode(stableStringify(envelope));
    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      record.signingPrivateKey,
      signedData
    );
    assertSameAccount(uid);

    return {
      envelope,
      signature: toBase64Url(signature),
      senderFingerprint: record.fingerprint
    };
  }

  async function encryptForRecipient(letter, recipientBundle) {
    return encryptForBundle(letter, recipientBundle, false);
  }

  async function encryptSenderCopy(letter) {
    const identity = await getPublicIdentity();
    const user = getUser();
    const bundle = { ...identity.publicBundle, uid: user.uid };
    return encryptForBundle(letter, bundle, true);
  }

  async function verifyEnvelopeSignature(packet, senderBundle) {
    if (
      !packet ||
      !packet.envelope ||
      typeof packet.signature !== "string"
    ) {
      throw new Error("Invalid signed Mail packet.");
    }

    const envelope = packet.envelope;
    validatePublicBundle(senderBundle, envelope.senderUID);

    if (
      envelope.format !== FORMAT_VERSION ||
      envelope.keyVersion !== KEY_VERSION ||
      typeof envelope.recipientUID !== "string" ||
      typeof envelope.ciphertext !== "string" ||
      typeof envelope.iv !== "string" ||
      typeof envelope.salt !== "string" ||
      !envelope.ephemeralPublic
    ) {
      throw new Error("Mail envelope format is invalid.");
    }

    const signingKey = await importSigningPublic(senderBundle.signing);
    const signature = fromBase64Url(packet.signature);
    const data = new TextEncoder().encode(stableStringify(envelope));

    return crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      signingKey,
      signature,
      data
    );
  }

  async function decryptFromSender(packet, senderBundle) {
    const user = getUser();
    const uid = user.uid;
    const envelope = packet?.envelope;

    if (!envelope || envelope.recipientUID !== uid) {
      throw new Error("This letter is not addressed to the active account.");
    }

    const record = await readRecord(uid);
    assertSameAccount(uid);
    if (!record?.agreementPrivateKey) {
      throw new Error("Mail keys are not initialized on this device.");
    }

    const verified = await verifyEnvelopeSignature(packet, senderBundle);
    assertSameAccount(uid);
    if (!verified) {
      throw new Error("Sender signature could not be verified. Letter blocked.");
    }

    const currentFingerprint = record.fingerprint;
    const recipientFingerprint = await sha256Base64Url(
      stableStringify(record.publicBundle)
    );
    if (currentFingerprint !== recipientFingerprint) {
      throw new Error("Local Mail key fingerprint check failed.");
    }

    const ephemeralPublicKey = await importAgreementPublic(envelope.ephemeralPublic);
    const salt = fromBase64Url(envelope.salt);
    const iv = fromBase64Url(envelope.iv);
    const ciphertext = fromBase64Url(envelope.ciphertext);

    if (salt.length !== 32 || iv.length !== 12 || ciphertext.length < 16) {
      throw new Error("Encrypted letter data is malformed.");
    }

    const messageKey = await deriveMessageKey(
      record.agreementPrivateKey,
      ephemeralPublicKey,
      salt,
      "MARVEA-MAIL-E2EE-v1"
    );

    const aad = new TextEncoder().encode(stableStringify({
      format: envelope.format,
      keyVersion: envelope.keyVersion,
      senderUID: envelope.senderUID,
      recipientUID: envelope.recipientUID,
      recipientFingerprint: envelope.recipientFingerprint,
      ephemeralPublic: envelope.ephemeralPublic,
      salt: envelope.salt,
      createdAt: envelope.createdAt
    }));

    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
        messageKey,
        ciphertext
      );
      assertSameAccount(uid);
      const letter = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
      return validateLetter(letter);
    } catch (error) {
      throw new Error("Letter authentication or decryption failed.");
    }
  }

  async function hasDeviceKeys() {
    const user = getUser();
    const record = await readRecord(user.uid);
    assertSameAccount(user.uid);
    return !!(
      record &&
      record.format === FORMAT_VERSION &&
      record.keyVersion === KEY_VERSION &&
      record.agreementPrivateKey &&
      record.signingPrivateKey &&
      record.publicBundle &&
      record.fingerprint
    );
  }

  function clearSession() {
    // Private keys remain in IndexedDB for this device. No key is held
    // in a module-level variable; account checks gate every operation.
  }

  window.MARVEA_MAIL_CRYPTO = Object.freeze({
    createDeviceKeys,
    hasDeviceKeys,
    getPublicIdentity,
    encryptForRecipient,
    encryptSenderCopy,
    verifyEnvelopeSignature,
    decryptFromSender,
    clearSession
  });

  console.log("MARVÉA MAIL CRYPTO FOUNDATION LOADED");
})();
