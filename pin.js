
/* =================================
   MARVÉA — PIN SECURITY SYSTEM
================================= */

const PIN_STORAGE_KEY = "marvea_pin_v2";
const PIN_MIGRATION_KEY = "marvea_pin_legacy_migrated_v1";

function getAccountPinKey() {
  const uid = window.marveaAuth?.currentUser?.uid;

  if (!uid) {
    throw new Error("No signed-in account.");
  }

  const accountKey = `${PIN_STORAGE_KEY}_${uid}`;

  // Existing PIN for this account
  if (localStorage.getItem(accountKey) !== null) {
    return accountKey;
  }

  // Transfer the old PIN only when the user explicitly approved
  // moving their legacy local vault during account creation.
  const legacyPin = localStorage.getItem(PIN_STORAGE_KEY);
  const migratedTo = localStorage.getItem(PIN_MIGRATION_KEY);
  const transferApproved =
    localStorage.getItem("marvea_legacy_transfer_opt_in_v1") === uid;

  if (legacyPin && transferApproved && !migratedTo) {
    localStorage.setItem(accountKey, legacyPin);
    localStorage.setItem(PIN_MIGRATION_KEY, uid);
  }

  return accountKey;
}

const BACKGROUND_GRACE_MS = 60 * 1000;

let pinUnlocked = false;
let pinBusy = false;
let securityInitialized = false;

let enteredPin = "";
let firstPin = "";
let pinMode = "enter";

let backgroundLockTimer = null;
let backgroundDeadline = null;


/* =================================
   BACKGROUND LOCK SYSTEM
================================= */

function clearBackgroundLock() {
  if (backgroundLockTimer !== null) {
    clearTimeout(backgroundLockTimer);
    backgroundLockTimer = null;
  }

  backgroundDeadline = null;
}


function lockMarveaVault() {
  if (!pinUnlocked) return;

  clearBackgroundLock();

  // Invalidate any outdated PIN operation.
  pinOperationVersion++;

  pinBusy = false;
  pinUnlocked = false;
  securityInitialized = false;

  enteredPin = "";
  firstPin = "";
  pinMode = "enter";

  // Clear the active encryption session.
  if (window.MARVEA_SYNC) {
    window.MARVEA_SYNC.clearSession();
  }

  showSecureScreen();
  showPinPanel();

  showSecureMessage(
    "Welcome back.",
    "Enter your 4-digit PIN to continue."
  );

  updateForgotPinVisibility();
}


function handleAppVisibility() {

  // App moved to background.
  if (document.hidden) {

    if (!pinUnlocked) return;

    clearBackgroundLock();

    backgroundDeadline =
      Date.now() + BACKGROUND_GRACE_MS;

    backgroundLockTimer = setTimeout(() => {

      if (
        pinUnlocked &&
        backgroundDeadline !== null &&
        Date.now() >= backgroundDeadline
      ) {
        lockMarveaVault();
      }

    }, BACKGROUND_GRACE_MS);

    return;
  }


  // App returned to foreground.
  if (backgroundDeadline === null) return;

  if (Date.now() >= backgroundDeadline) {
    lockMarveaVault();
  } else {
    clearBackgroundLock();
  }
}


let pinOperationVersion = 0;
let pinRuntimeUID =
  window.marveaAuth?.currentUser?.uid || null;

function isPinOperationCurrent(operation) {
  return !!(
    operation &&
    operation.version === pinOperationVersion &&
    window.marveaAuth?.currentUser?.uid === operation.uid
  );
}

function assertPinOperation(operation) {
  if (
    !isPinOperationCurrent(operation) ||
    !window.marveaAccountReady
  ) {
    throw new Error(
      "PIN operation interrupted by account change."
    );
  }
}

/* =================================
   PIN HASHING
================================= */

function pinToBase64(bytes) {
  return btoa(
    String.fromCharCode(...new Uint8Array(bytes))
  );
}

function pinFromBase64(value) {
  return Uint8Array.from(
    atob(value),
    char => char.charCodeAt(0)
  );
}

async function hashPin(pin, salt) {
  const material = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const hash = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt,
      iterations: 150000,
      hash: "SHA-256"
    },
    material,
    256
  );

  return pinToBase64(hash);
}

async function saveNewPin(pin, operation) {
  assertPinOperation(operation);

  const salt = crypto.getRandomValues(
    new Uint8Array(16)
  );

  const hash = await hashPin(pin, salt);

  // Recheck account after asynchronous hashing.
  assertPinOperation(operation);

  const accountPinKey =
    `${PIN_STORAGE_KEY}_${operation.uid}`;

  localStorage.setItem(
    accountPinKey,
    JSON.stringify({
      version: 1,
      salt: pinToBase64(salt),
      hash
    })
  );

  assertPinOperation(operation);

  return true;
}


async function verifyPin(pin, operation) {
  assertPinOperation(operation);

  // Resolve the account-specific key before hashing.
  const accountPinKey = getAccountPinKey();
  const saved = localStorage.getItem(accountPinKey);

  if (!saved) return false;

  const record = JSON.parse(saved);

  const salt = pinFromBase64(record.salt);
  const hash = await hashPin(pin, salt);

  assertPinOperation(operation);

  return hash === record.hash;
}

/* =================================
   SECURITY SCREEN
================================= */

function securityElement(id) {
  return document.getElementById(id);
}

function showSecureScreen() {
  const screen = securityElement("pinScreen");

  if (screen) screen.style.display = "flex";
  window.dispatchEvent(new CustomEvent("marvea:locked"));
}

function hideSecureScreen() {
  const screen = securityElement("pinScreen");

  if (screen) screen.style.display = "none";
}

function showSecureMessage(title, message) {
  const titleElement = securityElement("securityTitle");
  const messageElement = securityElement("securityMessage");

  if (titleElement) titleElement.textContent = title;
  if (messageElement) messageElement.textContent = message;

  clearSecurityError();
}

function showSecurityError(message) {
  const error = securityElement("securityError");

  if (error) error.textContent = message;
}

function clearSecurityError() {
  const error = securityElement("securityError");

  if (error) error.textContent = "";
}

function updateForgotPinVisibility() {
  const button = securityElement("forgotPinBtn");

  if (button) {
    button.hidden = pinMode !== "enter";
  }
}


/* =================================
   FORGOT PIN
================================= */

async function forgotPin() {
  if (pinBusy || pinUnlocked) return;
  if (pinMode !== "enter") return;

  const confirmed = typeof window.marveaConfirm === "function"
    ? await window.marveaConfirm({
        title: "Reset your MARVÉA PIN?",
        message: "You will create a new 4-digit PIN.",
        confirmText: "RESET PIN",
        danger: true
      })
    : window.confirm("Reset your MARVÉA PIN? You will create a new 4-digit PIN.");
  if (!confirmed) return;

  firstPin = "";
  pinMode = "create";

  clearEnteredPin();

  showSecureMessage(
    "Create a new PIN",
    "Choose your new 4-digit PIN."
  );

  updateForgotPinVisibility();
}

window.forgotPin = forgotPin;


/* =================================
   PIN DISPLAY
================================= */

function updatePinDots() {
  const dots = securityElement("pinDots");

  if (!dots) return;

  [...dots.children].forEach((dot, index) => {
    dot.classList.toggle(
      "filled",
      index < enteredPin.length
    );
  });
}

function clearEnteredPin() {
  enteredPin = "";
  updatePinDots();
}

function showPinPanel() {
  const pinPanel = securityElement("pinPanel");
  const passphrasePanel = securityElement("passphrasePanel");

  if (pinPanel) pinPanel.hidden = false;
  if (passphrasePanel) passphrasePanel.hidden = true;

  clearEnteredPin();
}


async function initializeMarveaSecurity() {
  if (!window.marveaAccountReady) return;

  if (securityInitialized || pinBusy) return;

  try {
    const pinKey = getAccountPinKey();
    const savedPin = localStorage.getItem(pinKey);

    securityInitialized = true;

    showSecureScreen();
    showPinPanel();

    if (!savedPin) {
      pinMode = "create";

      showSecureMessage(
        "Create your PIN",
        "Choose a 4-digit PIN."
      );

      updateForgotPinVisibility();
      return;
    }

    pinMode = "enter";

    showSecureMessage(
      "Welcome back.",
      "Enter your 4-digit PIN to continue."
    );

    updateForgotPinVisibility();

  } catch (error) {
    securityInitialized = false;

    console.error(
      "MARVÉA security initialization failed:",
      error
    );

    showSecurityError(
      "Unable to load this account's PIN. Please try again."
    );
  }
}


function resetMarveaPinRuntime(nextUID = null) {
  pinOperationVersion++;

  pinBusy = false;
  pinUnlocked = false;
  securityInitialized = false;

  enteredPin = "";
  firstPin = "";
  pinMode = "enter";

  clearBackgroundLock();

  pinRuntimeUID = nextUID;

  updatePinDots();
  updateForgotPinVisibility();

  if (!nextUID) {
    hideSecureScreen();
  }
}

window.resetMarveaPinRuntime = resetMarveaPinRuntime;

if (
  window.marveaAuth &&
  typeof window.marveaAuth.onAuthStateChanged === "function"
) {
  window.marveaAuth.onAuthStateChanged(user => {
    const nextUID = user?.uid || null;

    if (nextUID !== pinRuntimeUID) {
      resetMarveaPinRuntime(nextUID);
    }
  });
}

/* =================================
   PIN KEYPAD
================================= */

async function handlePinInput(digit) {
  if (
    pinBusy ||
    enteredPin.length >= 4 ||
    !/^\d$/.test(String(digit))
  ) {
    return;
  }

  enteredPin += String(digit);
  updatePinDots();

  if (enteredPin.length === 4) {
    await processEnteredPin();
  }
}

function deletePinDigit() {
  if (pinBusy) return;

  enteredPin = enteredPin.slice(0, -1);
  updatePinDots();
}

function clearPinDigits() {
  if (pinBusy) return;

  clearEnteredPin();
}


/* =================================
   PROCESS PIN
================================= */

async function processEnteredPin() {
  if (pinBusy) return;

  const operation = {
    version: ++pinOperationVersion,
    uid: window.marveaAuth?.currentUser?.uid
  };

  if (!operation.uid) return;

  pinBusy = true;

  const pin = enteredPin;

  try {

    assertPinOperation(operation);

    /* CREATE NEW PIN */
    if (pinMode === "create") {
      firstPin = pin;
      pinMode = "confirm";

      clearEnteredPin();

      showSecureMessage(
        "Confirm your PIN",
        "Enter your new 4-digit PIN again."
      );

      updateForgotPinVisibility();
      return;
    }

    /* CONFIRM NEW PIN */
    if (pinMode === "confirm") {

      if (pin !== firstPin) {
        firstPin = "";
        pinMode = "create";

        clearEnteredPin();

        showSecureMessage(
          "Create a new PIN",
          "The PINs did not match. Try again."
        );

        showSecurityError(
          "Please enter your PIN again."
        );

        updateForgotPinVisibility();
        return;
      }

      const saved = await saveNewPin(
        pin,
        operation
      );

      assertPinOperation(operation);

      if (!saved) {
        throw new Error("Unable to save PIN.");
      }

      firstPin = "";
      clearEnteredPin();

      await continueAfterPin(operation);
      return;
    }

    /* VERIFY EXISTING PIN */
    const valid = await verifyPin(
      pin,
      operation
    );

    assertPinOperation(operation);

    if (!valid) {
      clearEnteredPin();

      showSecurityError(
        "Incorrect PIN. Try again."
      );

      return;
    }

    clearEnteredPin();

    await continueAfterPin(operation);

  } catch (error) {

    // An old operation must not modify a new account.
    if (!isPinOperationCurrent(operation)) {
      return;
    }

    console.error("MARVÉA PIN error:", error);

    clearEnteredPin();

    if (typeof window.marveaConfirm === "function") {
      await window.marveaConfirm({ title: "PIN error", message: String(error), confirmText: "OK", cancelText: "CLOSE" });
    } else {
      console.error("PIN ERROR:", error);
    }

  } finally {

    // Do not unlock the busy state of a newer operation.
    if (isPinOperationCurrent(operation)) {
      pinBusy = false;
    }
  }
}

/* =================================
   AFTER PIN
================================= */

async function continueAfterPin(operation) {
  await finishSecuritySetup(operation);
}


async function finishSecuritySetup(operation) {

  const user = window.marveaAuth?.currentUser;

  if (!user) {
    showSecurityError("Please sign in first.");
    return;
  }

  const sessionUID = user.uid;

  assertPinOperation(operation);

  let syncSessionVersion = null;


  function verifyAccountSession() {

    assertPinOperation(operation);

    const currentUID =
      window.marveaAuth?.currentUser?.uid;

    if (
      !currentUID ||
      currentUID !== sessionUID ||
      !window.marveaAccountReady
    ) {
      throw new Error(
        "Account session changed. Please sign in again."
      );
    }

    if (syncSessionVersion !== null) {

      const sync = window.MARVEA_SYNC;

      if (
        !sync ||
        !sync.isReady() ||
        typeof sync.getSessionVersion !== "function" ||
        sync.getSessionVersion() !== syncSessionVersion
      ) {
        throw new Error(
          "Sync session was interrupted."
        );
      }
    }
  }


  try {

    verifyAccountSession();

    if (!window.MARVEA_SYNC) {
      throw new Error("Sync module is unavailable.");
    }

    if (typeof window.startMarveaApp !== "function") {
      throw new Error("MARVÉA data loader is unavailable.");
    }

    const started = await window.startMarveaApp();

    verifyAccountSession();

    if (!started) {
      throw new Error("Unable to load MARVÉA data.");
    }


    // Refresh profile
    if (window.refreshMarveaProfile) {
      await window.refreshMarveaProfile();
    }

    verifyAccountSession();


    // Refresh profile photo
    if (window.refreshMarveaProfilePhoto) {
      await window.refreshMarveaProfilePhoto();
    }

    verifyAccountSession();


    // Prepare sync session
    await window.MARVEA_SYNC.prepareSession();

    verifyAccountSession();

    if (
      typeof window.MARVEA_SYNC.getSessionVersion !== "function"
    ) {
      throw new Error("Sync session version is unavailable.");
    }

    syncSessionVersion =
      window.MARVEA_SYNC.getSessionVersion();

    verifyAccountSession();

    if (!window.MARVEA_SYNC.isReady()) {
      throw new Error("Sync session is not ready.");
    }


    // Initialize cloud sync
    const result =
      await window.MARVEA_SYNC.initializeSync();

    verifyAccountSession();
    // The explicit transfer choice is one-time and is consumed only
    // after account data and sync initialization complete successfully.
    localStorage.removeItem("marvea_legacy_transfer_opt_in_v1");

    if (!window.MARVEA_SYNC.isReady()) {
      throw new Error("Sync session was interrupted.");
    }

    if (result.status === "conflict") {
      throw new Error(
        "Local and cloud data have changed. Sync is paused to protect your data."
      );
    }

    if (
      !["uploaded", "restored", "current"].includes(result.status)
    ) {
      throw new Error("Unexpected sync result.");
    }


    // Refresh UI after cloud restore
    if (result.status === "restored") {

      if (window.refreshMarveaProfile) {
        await window.refreshMarveaProfile();
      }

      verifyAccountSession();

      if (window.refreshMarveaProfilePhoto) {
        await window.refreshMarveaProfilePhoto();
      }

      verifyAccountSession();
    }


    // Start remote listener
    window.MARVEA_SYNC.startRemoteListener();

    verifyAccountSession();


    // Unlock MARVÉA
    clearBackgroundLock();

    pinUnlocked = true;
    securityInitialized = true;

    hideSecureScreen();


    if (result.status === "uploaded") {
      toast("Your MARVÉA data is backed up.");
    } else if (result.status === "restored") {
      toast("Your cloud data has been restored.");
    }


  } catch (error) {

    // Ignore outdated account operations
    if (!isPinOperationCurrent(operation)) {
      return;
    }

    pinUnlocked = false;
    securityInitialized = false;

    // Clear encryption session on failure
    if (window.MARVEA_SYNC) {
      window.MARVEA_SYNC.clearSession();
    }

    console.error("MARVEA SYNC ERROR:", error);

    showSecurityError(
      error.message || "Unable to unlock your vault."
    );
  }
}


/* =================================
   EVENT LISTENERS
================================= */

function initializePinListeners() {
  const keypad = document.querySelector(".pin-keypad");

  if (keypad) {
    keypad.addEventListener("click", event => {
      const digitButton = event.target.closest("[data-digit]");
      const deleteButton = event.target.closest('[data-action="delete"]');
      const clearButton = event.target.closest('[data-action="clear"]');

      if (digitButton) {
        handlePinInput(digitButton.dataset.digit);
      }

      if (deleteButton) {
        deletePinDigit();
      }

      if (clearButton) {
        clearPinDigits();
      }
    });
  }

  if (window.marveaAccountReady) {
  initializeMarveaSecurity();
}
}

if (document.readyState === "loading") {
  document.addEventListener(
    "DOMContentLoaded",
    initializePinListeners
  );
} else {
  initializePinListeners();
}

document.addEventListener(
  "visibilitychange",
  handleAppVisibility
);

window.forgotPin = forgotPin;

console.log("MARVÉA PIN FILE LOADED");
console.log("FORGOT PIN:", typeof window.forgotPin);
