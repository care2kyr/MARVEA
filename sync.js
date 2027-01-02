window.MARVEA_SYNC = (() => {
  "use strict";

  /* =================================
     MARVÉA SYNC CONFIGURATION
  ================================= */

  const KEY_DB = "marvea_sync_keys";
  const KEY_STORE = "keys";
  const META_ID = "main";

  const CHUNK_SIZE = 300000;
  const BATCH_LIMIT = 400;

  const DATA_KEY = "marvea_data_v1";
  const DIRTY_KEY = "marvea_sync_dirty_v1";
  const GENERATION_KEY = "marvea_sync_generation_v1";


  function getAccountSyncStorageKey(baseKey) {
    const uid = getUser()?.uid;

    if (!uid) {
      throw new Error("No signed-in account.");
    }

    const accountKey = `${baseKey}_${uid}`;
    const migrationKey = `${baseKey}_migrated_to_uid`;

    if (localStorage.getItem(accountKey) !== null) {
      return accountKey;
    }

    const migratedTo = localStorage.getItem(migrationKey);
    const legacyValue = localStorage.getItem(baseKey);
    const transferApproved =
      localStorage.getItem("marvea_legacy_transfer_opt_in_v1") === uid;

    if (transferApproved && legacyValue !== null && !migratedTo) {
      localStorage.setItem(accountKey, legacyValue);
      localStorage.setItem(migrationKey, uid);
    }

    return accountKey;
  }

  let syncKey = null;
  let syncSalt = null;
  let syncUID = null;
  let syncSessionVersion = 0;

  let syncing = false;
  let syncOperationVersion = 0;
  let activeSyncOperation = null;

  let applyingRemote = false;
  let restoreOperationVersion = 0;
  let activeRestoreOperation = null;

  let pendingPassphraseCancel = null;

  let keyDBPromise = null;
  let syncTimer = null;
  let remoteUnsubscribe = null;
  let lastNotifiedGeneration = null;

  /* =================================
     FIREBASE
  ================================= */

  function getUser() {
    return window.marveaAuth?.currentUser || null;
  }

  function getDB() {
    if (!window.marveaDB) {
      throw new Error("Firebase is unavailable.");
    }

    return window.marveaDB;
  }

  function metaRef() {
    const user = getUser();

    if (!user) throw new Error("Please sign in first.");

    return getDB()
      .collection("users")
      .doc(user.uid)
      .collection("syncMeta")
      .doc(META_ID);
  }

  function chunksRef() {
    const user = getUser();

    if (!user) throw new Error("Please sign in first.");

    return getDB()
      .collection("users")
      .doc(user.uid)
      .collection("syncChunks");
  }


/* =================================
   DEVICE KEY DATABASE
   ACCOUNT-SPECIFIC + SESSION-SAFE
================================= */

function getDeviceKeyId(uid = null) {
  const user = getUser();
  const targetUID = uid || user?.uid;

  if (!user || !targetUID || user.uid !== targetUID) {
    throw new Error("Account session changed.");
  }

  return `syncKey_${targetUID}`;
}

function openKeyDB() {
  if (keyDBPromise) return keyDBPromise;

  keyDBPromise = new Promise((resolve, reject) => {

    const request = indexedDB.open(KEY_DB, 1);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(KEY_STORE)) {
        db.createObjectStore(KEY_STORE);
      }
    };

    request.onsuccess = () => resolve(request.result);

    request.onerror = () => {
      keyDBPromise = null;
      reject(request.error);
    };

  });

  return keyDBPromise;
}

async function saveDeviceKey(key, salt, uid = null) {

  const user = getUser();
  const targetUID = uid || user?.uid;

  if (!user || !targetUID || user.uid !== targetUID) {
    throw new Error("Account session changed.");
  }

  const deviceKeyId = getDeviceKeyId(targetUID);
  const db = await openKeyDB();

  if (getUser()?.uid !== targetUID) {
    throw new Error("Account changed before saving device key.");
  }

  return new Promise((resolve, reject) => {

    const transaction = db.transaction(
      KEY_STORE,
      "readwrite"
    );

    transaction.objectStore(KEY_STORE).put(
      { key, salt },
      deviceKeyId
    );

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);

  });
}

async function loadDeviceKey(uid = null) {

  const user = getUser();
  const targetUID = uid || user?.uid;

  if (!user || !targetUID || user.uid !== targetUID) {
    throw new Error("Account session changed.");
  }

  const deviceKeyId = getDeviceKeyId(targetUID);
  const db = await openKeyDB();

  if (getUser()?.uid !== targetUID) {
    throw new Error("Account changed before loading device key.");
  }

  return new Promise((resolve, reject) => {

    const transaction = db.transaction(
      KEY_STORE,
      "readonly"
    );

    const request = transaction
      .objectStore(KEY_STORE)
      .get(deviceKeyId);

    request.onsuccess = () => {
      resolve(request.result || null);
    };

    request.onerror = () => reject(request.error);

  });
}


/* =================================
   SESSION
   ACCOUNT + SESSION SAFE
================================= */

function setSyncKey(key, salt) {
  const user = getUser();

  if (!user || !key || !salt) {
    throw new Error("Invalid sync session.");
  }

  syncSessionVersion++;

  syncKey = key;
  syncSalt = salt;
  syncUID = user.uid;
}

function isReady() {
  const user = getUser();

  return !!(
    user &&
    syncKey &&
    syncSalt &&
    syncUID === user.uid
  );
}

function assertSyncSession(uid, version) {
  const user = getUser();

  if (
    !user ||
    user.uid !== uid ||
    syncUID !== uid ||
    syncSessionVersion !== version ||
    !isReady()
  ) {
    throw new Error(
      "Sync session changed. Operation cancelled for safety."
    );
  }
}

function isApplyingRemote() {
  return applyingRemote;
}

function clearSession() {
  // Invalidate every operation owned by the previous session.
  syncSessionVersion++;

  clearTimeout(syncTimer);
  syncTimer = null;

  if (remoteUnsubscribe) {
    remoteUnsubscribe();
    remoteUnsubscribe = null;
  }

  lastNotifiedGeneration = null;

  syncKey = null;
  syncSalt = null;
  syncUID = null;

  // Release only the previous session's locks. Its async finally
  // blocks carry old tokens and cannot clear a newer operation.
  syncOperationVersion++;
  activeSyncOperation = null;
  syncing = false;

  restoreOperationVersion++;
  activeRestoreOperation = null;
  applyingRemote = false;

  // Do not leave a passphrase prompt hanging across account changes.
  if (pendingPassphraseCancel) {
    pendingPassphraseCancel(
      "Passphrase entry was cancelled because the account session changed."
    );
  }
}

function markLocalChange() {
  if (applyingRemote) return;

  try {
    const dirtyKey =
      getAccountSyncStorageKey(DIRTY_KEY);

    localStorage.setItem(dirtyKey, "1");

    scheduleSync();

  } catch (error) {
    console.error(
      "MARVÉA dirty status error:",
      error
    );
  }
}

function scheduleSync() {
  if (!isReady() || applyingRemote) return;

  clearTimeout(syncTimer);

  const scheduledUID = syncUID;
  const scheduledVersion = syncSessionVersion;

  syncTimer = setTimeout(async () => {
    try {
      assertSyncSession(
        scheduledUID,
        scheduledVersion
      );

      await syncNow();

      assertSyncSession(
        scheduledUID,
        scheduledVersion
      );

      console.log("MARVÉA automatic sync complete.");

    } catch (error) {
      console.error(
        "MARVÉA automatic sync failed:",
        error
      );
    }
  }, 2000);
}


  /* =================================
     PASSPHRASE PANEL
  ================================= */

  function showPassphrasePanel(isNew) {

    const pinPanel = document.getElementById("pinPanel");
    const panel = document.getElementById("passphrasePanel");

    const input = document.getElementById("passphraseInput");
    const title = document.getElementById("securityTitle");
    const message = document.getElementById("securityMessage");
    const error = document.getElementById("securityError");

    if (!panel || !input) {
      throw new Error("Passphrase panel is missing.");
    }

    if (pinPanel) pinPanel.hidden = true;

    panel.hidden = false;

    input.value = "";

    input.placeholder = isNew
      ? "Create a sync passphrase (12+ characters)"
      : "Enter your sync passphrase";

    if (title) {
      title.textContent = isNew
        ? "Create your sync passphrase"
        : "Unlock your cloud vault";
    }

    if (message) {
      message.textContent = isNew
        ? "Keep this passphrase safe. You need it on new devices."
        : "Enter your existing cloud sync passphrase.";
    }

    if (error) error.textContent = "";

    input.focus();
  }

  function hidePassphrasePanel() {

    const panel = document.getElementById("passphrasePanel");
    const input = document.getElementById("passphraseInput");

    if (panel) panel.hidden = true;
    if (input) input.value = "";

  }

  function askPassphrase(isNew, verifyPassword) {

    return new Promise((resolve, reject) => {

      const input = document.getElementById("passphraseInput");
      const button = document.getElementById("passphraseSubmit");
      const error = document.getElementById("securityError");

      if (!input || !button) {
        reject(new Error("Passphrase controls are missing."));
        return;
      }

      showPassphrasePanel(isNew);

      let settled = false;

      const cleanup = () => {
        if (pendingPassphraseCancel === cancel) {
          pendingPassphraseCancel = null;
        }

        if (button.onclick === submitPassphrase) {
          button.onclick = null;
        }

        button.disabled = false;
      };

      const cancel = reason => {
        if (settled) return;

        settled = true;
        cleanup();
        hidePassphrasePanel();
        reject(new Error(reason || "Passphrase entry cancelled."));
      };

      const submitPassphrase = async () => {
        if (settled) return;

        const password = input.value;

        if (password.length < 12) {
          if (error) {
            error.textContent =
              "Passphrase must be at least 12 characters.";
          }
          return;
        }

        button.disabled = true;
        if (error) error.textContent = "";

        try {
          const result = await verifyPassword(password);

          // A session change may have cancelled this prompt while
          // encryption or database verification was still running.
          if (settled) return;

          settled = true;
          cleanup();
          hidePassphrasePanel();
          resolve(result);

        } catch (err) {
          if (settled) return;

          button.disabled = false;
          if (error) {
            error.textContent =
              err.message || "Unable to unlock cloud vault.";
          }
        }
      };

      button.disabled = false;
      button.onclick = submitPassphrase;
      pendingPassphraseCancel = cancel;
    });
  }

  
/* =================================
   PREPARE ENCRYPTION SESSION
   ACCOUNT-SAFE + SESSION CHECKS
================================= */

async function prepareSession() {

  const user = getUser();

  if (!user) {
    throw new Error("Please sign in first.");
  }

  if (!window.MARVEA_ENCRYPTION) {
    throw new Error("Encryption module is unavailable.");
  }

  if (isReady()) return true;

  const sessionUID = user.uid;
  const initialVersion = syncSessionVersion;

  function assertPreparingAccount() {
    if (
      getUser()?.uid !== sessionUID ||
      syncSessionVersion !== initialVersion
    ) {
      throw new Error(
        "Account session changed. Preparation cancelled."
      );
    }
  }

  assertPreparingAccount();

  const metadata = await metaRef().get();

  assertPreparingAccount();

  const cloudInfo = metadata.exists
    ? metadata.data()
    : null;

  const savedKey = await loadDeviceKey(sessionUID);

  assertPreparingAccount();

  /* EXISTING DEVICE KEY */

  if (
    savedKey &&
    savedKey.key &&
    savedKey.salt &&
    (!cloudInfo || savedKey.salt === cloudInfo.salt)
  ) {

    assertPreparingAccount();

    setSyncKey(savedKey.key, savedKey.salt);

    hidePassphrasePanel();

    return true;
  }

  /* FIRST DEVICE */

  if (!cloudInfo) {

    return askPassphrase(
      true,
      async password => {

        assertPreparingAccount();

        const created =
          await MARVEA_ENCRYPTION.createKey(password);

        assertPreparingAccount();

        await saveDeviceKey(
          created.key,
          created.salt,
          sessionUID
        );

        assertPreparingAccount();

        setSyncKey(
          created.key,
          created.salt
        );

        return true;
      }
    );
  }

  /* CLOUD METADATA VALIDATION */

  if (
    !cloudInfo ||
    cloudInfo.version !== 1 ||
    typeof cloudInfo.salt !== "string" ||
    typeof cloudInfo.generation !== "string" ||
    !/^[a-f0-9]{32}$/.test(cloudInfo.generation) ||
    !Number.isInteger(cloudInfo.total) ||
    cloudInfo.total < 1 ||
    cloudInfo.total > 10000
  ) {
    throw new Error("Cloud metadata is invalid.");
  }

  /* NEW DEVICE */

  return askPassphrase(
    false,
    async password => {

      assertPreparingAccount();

      const key = await MARVEA_ENCRYPTION.openKey(
        password,
        cloudInfo.salt
      );

      assertPreparingAccount();

      const firstChunk = await chunksRef()
        .doc(chunkId(cloudInfo.generation, 0))
        .get();

      assertPreparingAccount();

      if (!firstChunk.exists) {
        throw new Error("Cloud backup is incomplete.");
      }

      const firstChunkData = firstChunk.data();

      if (
        !firstChunkData ||
        firstChunkData.index !== 0 ||
        firstChunkData.total !== cloudInfo.total ||
        typeof firstChunkData.iv !== "string" ||
        typeof firstChunkData.ciphertext !== "string"
      ) {
        throw new Error("Cloud backup validation failed.");
      }

      const decrypted = await MARVEA_ENCRYPTION.decrypt(
        {
          iv: firstChunkData.iv,
          ciphertext: firstChunkData.ciphertext
        },
        key
      );

      assertPreparingAccount();

      if (typeof decrypted !== "string") {
        throw new Error("Invalid encryption passphrase.");
      }

      await saveDeviceKey(
        key,
        cloudInfo.salt,
        sessionUID
      );

      assertPreparingAccount();

      setSyncKey(
        key,
        cloudInfo.salt
      );

      return true;
    }
  );
}



/* =================================
   ENCODING
   VALIDATED SNAPSHOT CHUNKS
================================= */

function bytesToBase64(bytes) {

  if (!(bytes instanceof Uint8Array)) {
    throw new Error("Invalid byte data.");
  }

  let binary = "";

  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(
      ...bytes.subarray(i, i + 0x8000)
    );
  }

  return btoa(binary);
}

function base64ToBytes(value) {

  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  ) {
    throw new Error("Invalid Base64 data.");
  }

  const binary = atob(value);

  return Uint8Array.from(
    binary,
    character => character.charCodeAt(0)
  );
}

function splitSnapshot(snapshot) {

  if (!snapshot || typeof snapshot !== "object") {
    throw new Error("Invalid snapshot.");
  }

  if (
    !Number.isInteger(CHUNK_SIZE) ||
    CHUNK_SIZE < 1
  ) {
    throw new Error("Invalid chunk size.");
  }

  const serialized = JSON.stringify(snapshot);

  if (typeof serialized !== "string") {
    throw new Error("Snapshot serialization failed.");
  }

  const bytes = new TextEncoder().encode(serialized);

  const encoded = bytesToBase64(bytes);

  const chunks = [];

  for (let i = 0; i < encoded.length; i += CHUNK_SIZE) {
    chunks.push(
      encoded.slice(i, i + CHUNK_SIZE)
    );
  }

  if (
    chunks.length < 1 ||
    chunks.length > 10000
  ) {
    throw new Error("Snapshot exceeds chunk limit.");
  }

  return chunks;
}

function joinSnapshot(parts) {

  if (
    !Array.isArray(parts) ||
    parts.length < 1 ||
    parts.length > 10000
  ) {
    throw new Error("Invalid snapshot chunks.");
  }

  for (const part of parts) {

    if (
      typeof part !== "string" ||
      part.length === 0 ||
      part.length > CHUNK_SIZE
    ) {
      throw new Error("Invalid snapshot chunk data.");
    }
  }

  const encoded = parts.join("");

  const bytes = base64ToBytes(encoded);

  const serialized = new TextDecoder(
    "utf-8",
    { fatal: true }
  ).decode(bytes);

  const snapshot = JSON.parse(serialized);

  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    throw new Error("Invalid decoded snapshot.");
  }

  return snapshot;
}

function newGeneration() {

  const bytes = new Uint8Array(16);

  crypto.getRandomValues(bytes);

  return Array.from(
    bytes,
    byte => byte.toString(16).padStart(2, "0")
  ).join("");
}

function chunkId(generation, index) {

  return (
    generation + "_" +
    String(index).padStart(6, "0")
  );
}

  /* =================================
     PHOTO HELPERS
  ================================= */

  function blobToDataURL(blob) {

    return new Promise((resolve, reject) => {

      const reader = new FileReader();

      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);

      reader.readAsDataURL(blob);

    });
  }

  function dataURLToBlob(value) {

    if (typeof value !== "string" || !value.startsWith("data:image/")) {
      throw new Error("Invalid profile photo.");
    }

    const parts = value.split(",");

    if (parts.length !== 2) {
      throw new Error("Invalid profile photo.");
    }

    const match = parts[0].match(/data:(.*?);base64/);

    if (!match) {
      throw new Error("Invalid profile photo format.");
    }

    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    return new Blob([bytes], { type: match[1] });
  }

  
async function deleteAccountProfilePhoto() {
  const user = getUser();

  if (!user) {
    throw new Error("No signed-in account.");
  }

  const db = await openProfileDB();
  const photoKey = `avatar_${user.uid}`;

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      PROFILE_STORE,
      "readwrite"
    );

    transaction.objectStore(PROFILE_STORE).delete(photoKey);

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}



/* =================================
   LOCAL SNAPSHOT
   ACCOUNT-SPECIFIC + SESSION-SAFE
================================= */

async function createLocalSnapshot() {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  try {

    assertSyncSession(sessionUID, sessionVersion);

    const dataKey = getAccountStorageKey(DATA_KEY);
    const profileKey = getAccountProfileKey();

    const bouquetKey = getBouquetStorageKey();
    const archiveKey = getBouquetArchiveKey();
    const colorsKey =
      getAccountBouquetStorageKey("marvea_bouquet_colors_v1");
    const giftsKey = `marvea_secret_blooms_v1_${sessionUID}`;

    assertSyncSession(sessionUID, sessionVersion);

    const savedData = localStorage.getItem(dataKey);

    const localData = savedData === null
      ? emptyData()
      : JSON.parse(savedData);

    // Journals are stored separately in IndexedDB to avoid localStorage quota limits.
    if (typeof marveaReadJournal === "function") {
      const indexedJournal = await marveaReadJournal(sessionUID);
      if (indexedJournal !== null) localData.journal = indexedJournal;
    }

    if (!localData || !isValidData(localData)) {
      throw new Error(
        "Account-specific app data is invalid."
      );
    }

    const profileData = localStorage.getItem(profileKey);

    const bouquet = localStorage.getItem(bouquetKey);
    const archive = localStorage.getItem(archiveKey);
    const colors = localStorage.getItem(colorsKey);
    const gifts = localStorage.getItem(giftsKey) ?? "[]";

    assertSyncSession(sessionUID, sessionVersion);

    const photo = await loadProfilePhoto();

    assertSyncSession(sessionUID, sessionVersion);

    let profilePhoto = null;

    if (photo) {
      profilePhoto = await blobToDataURL(photo);

      assertSyncSession(sessionUID, sessionVersion);
    }

    return {
      version: 1,
      data: localData,
      bouquet,
      archive,
      colors,
      gifts,
      profile: profileData,
      profilePhoto
    };

  } catch (error) {

    if (
      getUser()?.uid !== sessionUID ||
      syncSessionVersion !== sessionVersion
    ) {
      throw new Error(
        "Account changed during snapshot creation. Operation cancelled."
      );
    }

    throw error;
  }
}


/* =================================
   SNAPSHOT VALIDATION
   STRICT + ACCOUNT-SAFE FORMAT
================================= */

function validateSnapshot(snapshot) {

  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot) ||
    snapshot.version !== 1
  ) {
    throw new Error("Unsupported cloud snapshot.");
  }

  if (
    !snapshot.data ||
    typeof snapshot.data !== "object" ||
    !isValidData(snapshot.data)
  ) {
    throw new Error("Cloud app data is invalid.");
  }

  // Accept older snapshots that predate the encrypted gift shelf.
  if (!("gifts" in snapshot)) snapshot.gifts = "[]";

  const optionalKeys = [
    "bouquet",
    "archive",
    "colors",
    "profile",
    "gifts"
  ];

  optionalKeys.forEach(key => {

    if (
      !(key in snapshot) ||
      (
        snapshot[key] !== null &&
        typeof snapshot[key] !== "string"
      )
    ) {
      throw new Error("Invalid cloud field: " + key);
    }

  });

  try {
    if (!Array.isArray(JSON.parse(snapshot.gifts))) {
      throw new Error("Gift shelf must be an array.");
    }
  } catch (_) {
    throw new Error("Invalid cloud gifts data.");
  }

  if (
    !("profilePhoto" in snapshot) ||
    (
      snapshot.profilePhoto !== null &&
      typeof snapshot.profilePhoto !== "string"
    )
  ) {
    throw new Error("Invalid profile photo.");
  }

  if (
    typeof snapshot.profilePhoto === "string" &&
    snapshot.profilePhoto.length > 7 * 1024 * 1024
  ) {
    throw new Error("Profile photo data is too large.");
  }

  return true;
}

/* =================================
   ENCRYPT SNAPSHOT
   SESSION-SAFE + CHUNK VALIDATION
================================= */

async function encryptSnapshot(snapshot) {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  function assertCurrentSession() {
    assertSyncSession(sessionUID, sessionVersion);
  }

  assertCurrentSession();

  const parts = splitSnapshot(snapshot);

  if (
    !Array.isArray(parts) ||
    parts.length < 1 ||
    parts.length > 10000
  ) {
    throw new Error("Invalid snapshot chunk count.");
  }

  const encrypted = [];

  for (let index = 0; index < parts.length; index++) {

    assertCurrentSession();

    if (typeof parts[index] !== "string") {
      throw new Error(
        `Invalid snapshot part at index ${index}.`
      );
    }

    const result = await MARVEA_ENCRYPTION.encrypt(
      parts[index],
      syncKey
    );

    assertCurrentSession();

    if (
      !result ||
      typeof result.iv !== "string" ||
      typeof result.ciphertext !== "string" ||
      result.iv.length === 0 ||
      result.ciphertext.length === 0 ||
      result.ciphertext.length >= 900000
    ) {
      throw new Error(
        `Invalid encrypted result at index ${index}.`
      );
    }

    encrypted.push({
      iv: result.iv,
      ciphertext: result.ciphertext,
      index,
      total: parts.length
    });
  }

  assertCurrentSession();

  return encrypted;
}

  
/* =================================
   WRITE CHUNKS
   ACCOUNT + SESSION-SAFE
================================= */

async function writeChunks(generation, chunks) {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  function assertCurrentSession() {
    assertSyncSession(sessionUID, sessionVersion);
  }

  assertCurrentSession();

  if (
    typeof generation !== "string" ||
    !/^[a-f0-9]{32}$/.test(generation)
  ) {
    throw new Error("Invalid generation ID.");
  }

  if (
    !Array.isArray(chunks) ||
    chunks.length < 1 ||
    chunks.length > 10000
  ) {
    throw new Error("Invalid encrypted chunk collection.");
  }

  const total = chunks.length;

  // Validate all chunks before writing anything.
  for (let index = 0; index < total; index++) {

    const chunk = chunks[index];

    if (
      !chunk ||
      chunk.index !== index ||
      chunk.total !== total ||
      typeof chunk.iv !== "string" ||
      typeof chunk.ciphertext !== "string" ||
      chunk.iv.length === 0 ||
      chunk.ciphertext.length === 0 ||
      chunk.ciphertext.length >= 900000
    ) {
      throw new Error(
        `Invalid encrypted chunk at index ${index}.`
      );
    }
  }

  assertCurrentSession();

  const collection = chunksRef();
  const database = getDB();

  for (
    let start = 0;
    start < total;
    start += BATCH_LIMIT
  ) {

    assertCurrentSession();

    const batch = database.batch();

    const batchChunks = chunks.slice(
      start,
      Math.min(start + BATCH_LIMIT, total)
    );

    batchChunks.forEach(chunk => {

      assertCurrentSession();

      batch.set(
        collection.doc(
          chunkId(generation, chunk.index)
        ),
        {
          iv: chunk.iv,
          ciphertext: chunk.ciphertext,
          index: chunk.index,
          total: chunk.total
        }
      );

    });

    assertCurrentSession();

    await batch.commit();

    assertCurrentSession();
  }

  return true;
}

  
/* =================================
   DELETE OLD CHUNKS
   ACCOUNT + SESSION-SAFE CLEANUP
================================= */

async function deleteGeneration(generation, total) {

  if (
    typeof generation !== "string" ||
    !/^[a-f0-9]{32}$/.test(generation) ||
    !Number.isInteger(total) ||
    total < 1 ||
    total > 10000
  ) {
    throw new Error("Invalid generation cleanup request.");
  }

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  function assertCleanupSession() {
    assertSyncSession(sessionUID, sessionVersion);
  }

  assertCleanupSession();

  const collection = chunksRef();
  const database = getDB();
  const metadataRef = metaRef();

  // Never delete the currently published generation.
  const metadata = await metadataRef.get();

  assertCleanupSession();

  if (!metadata.exists) {
    throw new Error("Cloud metadata is missing. Cleanup stopped.");
  }

  const cloudInfo = metadata.data();

  if (
    !cloudInfo ||
    typeof cloudInfo.generation !== "string" ||
    cloudInfo.generation === generation
  ) {
    throw new Error(
      "Cannot delete the active cloud generation."
    );
  }

  for (
    let start = 0;
    start < total;
    start += BATCH_LIMIT
  ) {

    assertCleanupSession();

    // Recheck before each deletion batch.
    const latestMetadata = await metadataRef.get();

    assertCleanupSession();

    if (!latestMetadata.exists) {
      throw new Error("Cloud metadata unavailable. Cleanup stopped.");
    }

    const latestInfo = latestMetadata.data();

    if (
      !latestInfo ||
      latestInfo.generation === generation
    ) {
      throw new Error(
        "Generation became active. Cleanup stopped."
      );
    }

    const batch = database.batch();

    for (
      let index = start;
      index < Math.min(start + BATCH_LIMIT, total);
      index++
    ) {

      assertCleanupSession();

      batch.delete(
        collection.doc(
          chunkId(generation, index)
        )
      );
    }

    assertCleanupSession();

    await batch.commit();

    assertCleanupSession();
  }

  return true;
}


/* =================================
   UPLOAD SNAPSHOT — ACCOUNT-SPECIFIC
   SESSION SAFE + VERSION CHECK
   CLEANUP TEMPORARILY DISABLED
================================= */

async function uploadSnapshot(snapshot, expectedGeneration = null) {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  if (syncing) {
    throw new Error("A sync operation is already running.");
  }

  validateSnapshot(snapshot);

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  const generationKey =
    getAccountSyncStorageKey(GENERATION_KEY);

  const dirtyKey =
    getAccountSyncStorageKey(DIRTY_KEY);

  const operationToken = ++syncOperationVersion;
  activeSyncOperation = operationToken;
  syncing = true;

  let generation = null;
  let encrypted = [];
  let published = false;

  try {

    assertSyncSession(sessionUID, sessionVersion);

    const database = getDB();
    const metadataRef = metaRef();

    const previous = await metadataRef.get();

    assertSyncSession(sessionUID, sessionVersion);

    const oldInfo = previous.exists
      ? previous.data()
      : null;

    const currentGeneration =
      oldInfo?.generation || null;

    if (currentGeneration !== expectedGeneration) {
      throw new Error(
        "Cloud data changed. Upload cancelled to protect your data."
      );
    }

    generation = newGeneration();

    encrypted = await encryptSnapshot(snapshot);

    assertSyncSession(sessionUID, sessionVersion);

    await writeChunks(generation, encrypted);

    assertSyncSession(sessionUID, sessionVersion);

    await database.runTransaction(async transaction => {

      assertSyncSession(sessionUID, sessionVersion);

      const latest = await transaction.get(metadataRef);

      assertSyncSession(sessionUID, sessionVersion);

      const latestInfo = latest.exists
        ? latest.data()
        : null;

      const latestGeneration =
        latestInfo?.generation || null;

      if (latestGeneration !== expectedGeneration) {
        throw new Error(
          "Cloud data changed during upload. New snapshot was not published."
        );
      }

      assertSyncSession(sessionUID, sessionVersion);

      transaction.set(metadataRef, {
        version: 1,
        salt: syncSalt,
        generation,
        total: encrypted.length,
        updatedAt:
          firebase.firestore.FieldValue.serverTimestamp()
      });

    });

    published = true;

    assertSyncSession(sessionUID, sessionVersion);

    localStorage.setItem(generationKey, generation);
    localStorage.removeItem(dirtyKey);

    return true;

  } catch (error) {

    // Do not delete temporary chunks yet.
    // Preserve them until cleanup safety is fully reviewed.

    if (generation && encrypted.length && !published) {
      console.warn(
        "Temporary encrypted chunks retained:",
        generation
      );
    }

    throw error;

  } finally {

    // An older account's operation must never release a newer lock.
    if (activeSyncOperation === operationToken) {
      activeSyncOperation = null;
      syncing = false;
    }

  }
}

/* =================================
   DOWNLOAD SNAPSHOT
   SESSION-SAFE VERSION
================================= */

async function downloadSnapshot() {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  try {

    assertSyncSession(sessionUID, sessionVersion);

    const metadata = await metaRef().get();

    assertSyncSession(sessionUID, sessionVersion);

    if (!metadata.exists) return null;

    const info = metadata.data();

    if (
      !info ||
      info.version !== 1 ||
      typeof info.salt !== "string" ||
      info.salt !== syncSalt ||
      typeof info.generation !== "string" ||
      !/^[a-f0-9]{32}$/.test(info.generation) ||
      !Number.isInteger(info.total) ||
      info.total < 1 ||
      info.total > 10000
    ) {
      throw new Error("Invalid cloud metadata.");
    }

    const collection = chunksRef();
    const parts = [];

    for (
      let index = 0;
      index < info.total;
      index++
    ) {

      assertSyncSession(sessionUID, sessionVersion);

      const result = await collection
        .doc(chunkId(info.generation, index))
        .get();

      assertSyncSession(sessionUID, sessionVersion);

      if (!result.exists) {
        throw new Error("Cloud backup is incomplete.");
      }

      const document = result.data();

      if (
        !document ||
        document.index !== index ||
        document.total !== info.total ||
        typeof document.iv !== "string" ||
        typeof document.ciphertext !== "string"
      ) {
        throw new Error("Cloud backup validation failed.");
      }

      const decrypted = await MARVEA_ENCRYPTION.decrypt(
        {
          iv: document.iv,
          ciphertext: document.ciphertext
        },
        syncKey
      );

      assertSyncSession(sessionUID, sessionVersion);

      if (typeof decrypted !== "string") {
        throw new Error("Invalid cloud data.");
      }

      parts.push(decrypted);
    }

    assertSyncSession(sessionUID, sessionVersion);

    const snapshot = joinSnapshot(parts);

    assertSyncSession(sessionUID, sessionVersion);

    return snapshot;

  } catch (error) {

    if (
      getUser()?.uid !== sessionUID ||
      syncSessionVersion !== sessionVersion
    ) {
      throw new Error(
        "Account changed during download. Operation cancelled."
      );
    }

    throw error;
  }
}


/* =================================
   RESTORE SNAPSHOT
   ACCOUNT-SPECIFIC + SESSION-SAFE
================================= */

async function restoreLocalSnapshot(snapshot, cloudInfo = null) {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  assertSyncSession(sessionUID, sessionVersion);

  validateSnapshot(snapshot);

  const accountDataKey = getAccountStorageKey(DATA_KEY);
  const bouquetKey = getBouquetStorageKey();
  const archiveKey = getBouquetArchiveKey();
  const colorsKey =
    getAccountBouquetStorageKey("marvea_bouquet_colors_v1");
  const giftsKey = `marvea_secret_blooms_v1_${sessionUID}`;

  const profileKey = getAccountProfileKey();

  const generationKey =
    getAccountSyncStorageKey(GENERATION_KEY);

  const dirtyKey =
    getAccountSyncStorageKey(DIRTY_KEY);

  const storageKeys = [
    accountDataKey,
    bouquetKey,
    archiveKey,
    colorsKey,
    profileKey,
    giftsKey
  ];

  const previousStorage = {};

  storageKeys.forEach(key => {
    previousStorage[key] = localStorage.getItem(key);
  });

  const previousGeneration =
    localStorage.getItem(generationKey);

  const previousDirty =
    localStorage.getItem(dirtyKey);

  const previousAppData =
    JSON.parse(JSON.stringify(data));

  const previousIndexedJournal = typeof marveaReadJournal === "function"
    ? await marveaReadJournal(sessionUID)
    : null;

  const oldPhoto = await loadProfilePhoto();

  assertSyncSession(sessionUID, sessionVersion);

  if (activeRestoreOperation !== null) {
    throw new Error("A remote restore is already running.");
  }

  const restoreToken = ++restoreOperationVersion;
  activeRestoreOperation = restoreToken;
  applyingRemote = true;

  function assertRestoreOwner() {
    assertSyncSession(sessionUID, sessionVersion);

    if (activeRestoreOperation !== restoreToken) {
      throw new Error("Remote restore was interrupted.");
    }
  }

  try {

    assertRestoreOwner();

    // Complete asynchronous photo work before committing the local
    // snapshot keys. This minimizes partially restored local data if
    // the account changes while an IndexedDB operation is pending.
    if (snapshot.profilePhoto) {

      const blob = dataURLToBlob(snapshot.profilePhoto);

      if (blob.size > 5 * 1024 * 1024) {
        throw new Error("Profile photo exceeds 5 MB.");
      }

      assertRestoreOwner();

      await saveProfilePhoto(blob);

      assertRestoreOwner();

    } else {

      assertRestoreOwner();

      await deleteAccountProfilePhoto();

      assertRestoreOwner();
    }

    let restoredGeneration = cloudInfo?.generation;

    if (!restoredGeneration) {

      const metadata = await metaRef().get();

      assertRestoreOwner();

      if (!metadata.exists) {
        throw new Error("Cloud metadata is missing.");
      }

      restoredGeneration = metadata.data()?.generation;
    }

    if (
      typeof restoredGeneration !== "string" ||
      !/^[a-f0-9]{32}$/.test(restoredGeneration)
    ) {
      throw new Error("Invalid restored cloud generation.");
    }

    assertRestoreOwner();

    // Commit journal data to IndexedDB before the compact local app record.
    if (typeof marveaWriteJournal === "function") {
      await marveaWriteJournal(sessionUID, snapshot.data.journal || []);
      assertRestoreOwner();
    }

    const compactSnapshotData = { ...snapshot.data, journal: [] };
    const values = {
      [accountDataKey]: JSON.stringify(compactSnapshotData),
      [bouquetKey]: snapshot.bouquet,
      [archiveKey]: snapshot.archive,
      [colorsKey]: snapshot.colors,
      [profileKey]: snapshot.profile,
      [giftsKey]: snapshot.gifts ?? "[]"
    };

    Object.entries(values).forEach(([key, value]) => {
      assertRestoreOwner();

      if (value === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, value);
      }
    });

    data = JSON.parse(JSON.stringify(snapshot.data));

    localStorage.setItem(generationKey, restoredGeneration);
    localStorage.removeItem(dirtyKey);

    if (typeof renderAll === "function") {
      renderAll();
    }

    if (typeof window.refreshMarveaProfile === "function") {
      await window.refreshMarveaProfile();
      assertRestoreOwner();
    }

    if (typeof window.refreshMarveaProfilePhoto === "function") {
      await window.refreshMarveaProfilePhoto();
      assertRestoreOwner();
    }

    assertRestoreOwner();

    return true;

  } catch (error) {

    // Roll back only while this restore still owns the lock. A stale
    // restore must not overwrite data written by a newer session.
    const ownsRestore =
      activeRestoreOperation === restoreToken;

    if (ownsRestore) {
      if (typeof marveaWriteJournal === "function") {
        try {
          if (previousIndexedJournal === null && typeof marveaDeleteJournal === "function") {
            await marveaDeleteJournal(sessionUID);
          } else if (previousIndexedJournal !== null) {
            await marveaWriteJournal(sessionUID, previousIndexedJournal);
          }
        } catch (journalRollbackError) {
          console.error("Journal rollback failed:", journalRollbackError);
        }
      }
      storageKeys.forEach(key => {

      const value = previousStorage[key];

      if (value === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, value);
      }
    });

      if (previousGeneration === null) {
        localStorage.removeItem(generationKey);
      } else {
        localStorage.setItem(generationKey, previousGeneration);
      }

      if (previousDirty === null) {
        localStorage.removeItem(dirtyKey);
      } else {
        localStorage.setItem(dirtyKey, previousDirty);
      }
    }

    const sameSession =
      ownsRestore &&
      getUser()?.uid === sessionUID &&
      syncSessionVersion === sessionVersion &&
      isReady();

    // Only restore avatar and UI if the original
    // account session is still active.
    if (sameSession) {

      try {

        if (oldPhoto) {
          await saveProfilePhoto(oldPhoto);
        } else {
          await deleteAccountProfilePhoto();
        }

        assertRestoreOwner();

      } catch (rollbackError) {
        console.error(
          "Profile photo rollback failed:",
          rollbackError
        );
      }

      if (
        getUser()?.uid === sessionUID &&
        syncSessionVersion === sessionVersion &&
        isReady()
      ) {

        data = previousAppData;

        if (typeof renderAll === "function") {
          renderAll();
        }

        try {
          if (typeof window.refreshMarveaProfile === "function") {
            await window.refreshMarveaProfile();
            assertRestoreOwner();
          }

          if (typeof window.refreshMarveaProfilePhoto === "function") {
            await window.refreshMarveaProfilePhoto();
            assertRestoreOwner();
          }
        } catch (rollbackUIError) {
          console.error(
            "Profile UI rollback failed:",
            rollbackUIError
          );
        }
      }

    } else {

      console.warn(
        "Restore interrupted because the account session changed."
      );
    }

    throw error;

  } finally {

    // Do not clear a newer restore's remote-apply state.
    if (activeRestoreOperation === restoreToken) {
      activeRestoreOperation = null;
      applyingRemote = false;
    }
  }
}




/* =================================
   CHECK LOCAL DATA
   ACCOUNT-SPECIFIC + SESSION-SAFE
================================= */

async function hasLocalData() {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  function assertCurrentSession() {
    assertSyncSession(sessionUID, sessionVersion);
  }

  assertCurrentSession();

  const dataKey = getAccountSyncStorageKey(DATA_KEY);
  const bouquetKey = getBouquetStorageKey();
  const archiveKey = getBouquetArchiveKey();

  const colorsKey =
    getAccountBouquetStorageKey("marvea_bouquet_colors_v1");

  const profileKey = getAccountProfileKey();

  const saved = localStorage.getItem(dataKey);

  if (saved !== null) {

    let localData;

    try {
      localData = JSON.parse(saved);
    } catch (error) {
      throw new Error(
        "Account-specific local data is corrupted."
      );
    }

    if (!isValidData(localData)) {
      throw new Error(
        "Account-specific local data is invalid."
      );
    }

    const hasEntries = [
      "photos",
      "journal",
      "keepsakes",
      "dates"
    ].some(key => localData[key].length > 0);

    if (hasEntries) return true;
  }

  assertCurrentSession();

  // A new device creates a temporary profile before cloud sync starts.
  // That generated default profile must not make an otherwise-empty device
  // look like it contains local vault data; otherwise cloud restore is
  // incorrectly classified as a conflict.
  const savedProfileRaw = localStorage.getItem(profileKey);
  let hasMeaningfulProfile = false;

  if (savedProfileRaw !== null) {
    let savedProfile;
    try {
      savedProfile = JSON.parse(savedProfileRaw);
    } catch (error) {
      throw new Error("Account-specific profile data is corrupted.");
    }

    const displayName = String(savedProfile?.displayName || "").trim();
    const username = String(savedProfile?.username || "").trim();
    const quote = String(savedProfile?.quote || "").trim();
    const theme = String(savedProfile?.theme || "cream");
    const authUsername = String(getUser()?.displayName || "").trim();
    const isGeneratedDefault =
      /^marvea\d{2}$/i.test(displayName) &&
      (!authUsername || username === authUsername) &&
      !quote &&
      theme === "cream";

    hasMeaningfulProfile = !isGeneratedDefault;
  }

  const otherKeys = [
    bouquetKey,
    archiveKey,
    colorsKey
  ];

  if (
    hasMeaningfulProfile ||
    otherKeys.some(key => localStorage.getItem(key) !== null)
  ) {
    return true;
  }

  assertCurrentSession();

  const photo = await loadProfilePhoto();

  assertCurrentSession();

  return !!photo;
}


/* =================================
   INITIAL SYNC — ACCOUNT-SPECIFIC
   SESSION + VERSION SAFE
================================= */

async function initializeSync() {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is not ready.");
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  function assertCurrentSession() {
    assertSyncSession(sessionUID, sessionVersion);
  }

  assertCurrentSession();

  const generationKey =
    getAccountSyncStorageKey(GENERATION_KEY);

  const dirtyKey =
    getAccountSyncStorageKey(DIRTY_KEY);

  const metadata = await metaRef().get();

  assertCurrentSession();

  // FIRST DEVICE
  if (!metadata.exists) {

    const snapshot = await createLocalSnapshot();

    assertCurrentSession();

    await uploadSnapshot(snapshot, null);

    assertCurrentSession();

    return { status: "uploaded" };
  }

  const cloudInfo = metadata.data();

  if (
    !cloudInfo ||
    cloudInfo.version !== 1 ||
    typeof cloudInfo.salt !== "string" ||
    cloudInfo.salt !== syncSalt ||
    typeof cloudInfo.generation !== "string" ||
    !/^[a-f0-9]{32}$/.test(cloudInfo.generation) ||
    !Number.isInteger(cloudInfo.total) ||
    cloudInfo.total < 1 ||
    cloudInfo.total > 10000
  ) {
    throw new Error(
      "Cloud metadata is invalid. Sync stopped for safety."
    );
  }

  const localExists = await hasLocalData();

  assertCurrentSession();

  const lastGeneration =
    localStorage.getItem(generationKey);

  const isDirty =
    localStorage.getItem(dirtyKey) === "1";

  // LOCAL CHANGES
  if (
    lastGeneration === cloudInfo.generation &&
    isDirty
  ) {

    const snapshot = await createLocalSnapshot();

    assertCurrentSession();

    await uploadSnapshot(
      snapshot,
      cloudInfo.generation
    );

    assertCurrentSession();

    return { status: "uploaded" };
  }

  // NEW DEVICE — ONLY WHEN THERE ARE NO LOCAL CHANGES
if (!localExists && !isDirty) {

  const snapshot = await downloadSnapshot();

  assertCurrentSession();

  await restoreLocalSnapshot(snapshot, cloudInfo);

  assertCurrentSession();

  return { status: "restored" };
}

  // SAME VERSION
  if (
    lastGeneration === cloudInfo.generation &&
    !isDirty
  ) {
    return { status: "current" };
  }

  // CLOUD NEWER, NO LOCAL CHANGES
  if (
    lastGeneration &&
    lastGeneration !== cloudInfo.generation &&
    !isDirty
  ) {

    const snapshot = await downloadSnapshot();

    assertCurrentSession();

    await restoreLocalSnapshot(snapshot, cloudInfo);

    assertCurrentSession();

    return { status: "restored" };
  }

  // CONFLICT
  return { status: "conflict" };
}

  

/* =================================
   MANUAL SYNC — ACCOUNT-SPECIFIC
   SESSION + VERSION SAFE
================================= */

async function syncNow() {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  if (syncing) {
    return false;
  }

  const sessionUID = user.uid;
  const sessionVersion = syncSessionVersion;

  function assertCurrentSession() {
    assertSyncSession(sessionUID, sessionVersion);
  }

  assertCurrentSession();

  const generationKey =
    getAccountSyncStorageKey(GENERATION_KEY);

  const metadata = await metaRef().get();

  assertCurrentSession();

  if (!metadata.exists) {
    throw new Error(
      "Cloud is not initialized. Run initial sync first."
    );
  }

  const cloudInfo = metadata.data();

  if (
    !cloudInfo ||
    cloudInfo.version !== 1 ||
    typeof cloudInfo.salt !== "string" ||
    cloudInfo.salt !== syncSalt ||
    typeof cloudInfo.generation !== "string" ||
    !/^[a-f0-9]{32}$/.test(cloudInfo.generation) ||
    !Number.isInteger(cloudInfo.total) ||
    cloudInfo.total < 1 ||
    cloudInfo.total > 10000
  ) {
    throw new Error(
      "Cloud metadata is invalid. Sync stopped for safety."
    );
  }

  const lastGeneration =
    localStorage.getItem(generationKey);

  if (!lastGeneration) {
    throw new Error(
      "Local cloud version is missing. Upload paused."
    );
  }

  if (lastGeneration !== cloudInfo.generation) {
    throw new Error(
      "Cloud data changed on another device. Sync paused."
    );
  }

  assertCurrentSession();

  const snapshot = await createLocalSnapshot();

  assertCurrentSession();

  const result = await uploadSnapshot(
    snapshot,
    cloudInfo.generation
  );

  assertCurrentSession();

  return result;
}



/* =================================
   REMOTE UPDATE DETECTION
   ACCOUNT + SESSION-SAFE LISTENER
================================= */

function startRemoteListener() {

  const user = getUser();

  if (!isReady() || !user) {
    throw new Error("Sync session is locked.");
  }

  if (remoteUnsubscribe) {
    remoteUnsubscribe();
    remoteUnsubscribe = null;
  }

  const listenerUID = user.uid;
  const listenerVersion = syncSessionVersion;

  const generationKey =
    getAccountSyncStorageKey(GENERATION_KEY);

  const dirtyKey =
    getAccountSyncStorageKey(DIRTY_KEY);

  remoteUnsubscribe = metaRef().onSnapshot(

    snapshot => {

      // Ignore updates from an old account/session.
      if (
        getUser()?.uid !== listenerUID ||
        syncSessionVersion !== listenerVersion ||
        !isReady() ||
        !window.marveaAccountReady
      ) {
        return;
      }

      if (!snapshot.exists || syncing) return;

      const cloudInfo = snapshot.data();

      // Validate incoming cloud metadata.
      if (
        !cloudInfo ||
        cloudInfo.version !== 1 ||
        typeof cloudInfo.salt !== "string" ||
        cloudInfo.salt !== syncSalt ||
        typeof cloudInfo.generation !== "string" ||
        !/^[a-f0-9]{32}$/.test(cloudInfo.generation) ||
        !Number.isInteger(cloudInfo.total) ||
        cloudInfo.total < 1 ||
        cloudInfo.total > 10000
      ) {
        console.error("Invalid remote sync metadata.");
        toast("Cloud update could not be verified.");
        return;
      }

      const localGeneration =
        localStorage.getItem(generationKey);

      if (
        !localGeneration ||
        cloudInfo.generation === localGeneration
      ) {
        return;
      }

      if (
        lastNotifiedGeneration === cloudInfo.generation
      ) {
        return;
      }

      lastNotifiedGeneration = cloudInfo.generation;

      if (localStorage.getItem(dirtyKey) === "1") {

        toast(
          "Cloud changed on another device. Your local changes are protected. Sync is paused."
        );

      } else {

        toast(
          "A newer MARVÉA backup is available. Lock and reopen to check for updates."
        );
      }
    },

    error => {

      if (
        getUser()?.uid !== listenerUID ||
        syncSessionVersion !== listenerVersion
      ) {
        return;
      }

      console.error("Remote listener failed:", error);
    }
  );
}


/* =================================
     PUBLIC API
  ================================= */

  
return {

  prepareSession,
  setSyncKey,

  isReady,
  getSessionVersion: () => syncSessionVersion,
  isApplyingRemote,

  markLocalChange,
  scheduleSync,

  createLocalSnapshot,
  restoreLocalSnapshot,

  uploadSnapshot,
  downloadSnapshot,

  initializeSync,
  syncNow,

  startRemoteListener,

  clearSession

};


})();

console.log("MARVÉA COMPLETE SYNC MODULE LOADED");
