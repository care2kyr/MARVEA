
/* =================================
   MARVÉA — FIREBASE AUTHENTICATION
   Username Registration + Verification
================================= */

const auth = window.marveaAuth;

let authMode = "signin";
let authFlowBusy = false;
let verificationPromise = null;
let verificationUid = null;
let verificationVersion = 0;
let authStateVersion = 0;

let pendingAuthStateUser = null;
let hasPendingAuthState = false;
let processingAuthState = false;

// Tracks which account owns the current in-memory app runtime.
let activeMarveaRuntimeUID = null;

function resetMarveaRuntimeForAccount(nextUID) {

  // Do not reset again for the same account.
  if (activeMarveaRuntimeUID === nextUID) {
    return false;
  }

  // Reset PIN runtime through the PIN module's public API.
  // This also invalidates in-flight PIN operations for the old account.
  if (typeof window.resetMarveaPinRuntime === "function") {
    window.resetMarveaPinRuntime(nextUID);
  } else {
    if (typeof clearBackgroundLock === "function") {
      clearBackgroundLock();
    }
    pinUnlocked = false;
    securityInitialized = false;
  }

  // Clear previous account's in-memory data.
  if (typeof emptyData === "function") {
    data = emptyData();
  }

  // Mark the new active runtime owner.
  activeMarveaRuntimeUID = nextUID;

  return true;
}

const authScreen = document.getElementById("authScreen");
const authForm = document.getElementById("authForm");
const authTitle = document.getElementById("authTitle");
const authSubtitle = document.getElementById("authSubtitle");
const authEmail = document.getElementById("authEmail");
const authUsername = document.getElementById("authUsername");
const authUsernameGroup = document.getElementById("authUsernameGroup");
const authPassword = document.getElementById("authPassword");
const authMessage = document.getElementById("authMessage");
const authSubmit = document.getElementById("authSubmit");
const authSwitch = document.getElementById("authSwitch");
const authSwitchText = document.getElementById("authSwitchText");

window.marveaAccountReady = false;
window.marveaUsernameReady = false;


/* =================================
   AUTH MODE
================================= */

function setAuthMode(mode) {
  authMode = mode;
  const creating = mode === "signup";

  authUsernameGroup.hidden = !creating;
  authUsername.required = creating;

  if (!creating) authUsername.value = "";

  authTitle.textContent = creating ? "Create account" : "Sign in";
  authSubtitle.textContent = creating
    ? "Create your MARVÉA account."
    : "Enter your account details to continue.";

  authSubmit.textContent = creating ? "Create account" : "Sign in";
  authSwitchText.textContent = creating
    ? "Already have an account?"
    : "New to MARVÉA?";
  authSwitch.textContent = creating ? "Sign in" : "Create account";

  authPassword.autocomplete = creating
    ? "new-password"
    : "current-password";

  authMessage.textContent = "";
  authPassword.value = "";
}


/* =================================
   AUTH SCREEN
================================= */

function showAuthScreen() {
  authScreen.hidden = false;

  const pinScreen = document.getElementById("pinScreen");
  if (pinScreen) pinScreen.style.display = "none";
}

function hideAuthScreen() {
  authScreen.hidden = true;
}


/* =================================
   ERROR MESSAGES
================================= */

function getAuthErrorMessage(error) {
  const code = error.code || error.message;

  switch (code) {
    case "auth/invalid-email":
      return "Please enter a valid email address.";

    case "auth/user-not-found":
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "Incorrect email or password.";

    case "auth/email-already-in-use":
      return "This email already has an account.";

    case "auth/weak-password":
      return "Password must contain at least 6 characters.";

    case "auth/too-many-requests":
      return "Too many attempts. Please try again later.";

    case "auth/network-request-failed":
    case "unavailable":
    case "firestore/unavailable":
      return "Connection problem. Please check your internet.";

    case "invalid-username":
      return "Username must be 3–20 characters using letters, numbers, or underscores.";

    case "username-taken":
      return "This MARVÉA username is already taken.";

    case "username-not-found":
      return "Your MARVÉA username could not be verified.";

    case "firestore-unavailable":
      return "MARVÉA database is unavailable. Please try again.";

    case "permission-denied":
    case "firestore/permission-denied":
      return "MARVÉA cannot access the username directory yet.";

    case "account-session-changed":
      return "Your account session changed. Please sign in again.";

    case "invalid-user":
      return "Unable to verify this account. Please sign in again.";

    case "account-not-ready":
      return "Please wait until your account is fully verified.";

    case "no-active-account":
      return "There is no active account to sign out.";

    default:
      return "Unable to continue. Please try again.";
  }
}


/* =================================
   VERIFY USERNAME
================================= */

async function verifyMarveaUser(user) {
  if (!user || !user.uid) {
    throw new Error("invalid-user");
  }

  if (verificationPromise && verificationUid === user.uid) {
    return verificationPromise;
  }

  const sessionUID = user.uid;
  const currentAttempt = ++verificationVersion;

  verificationUid = sessionUID;

  const assertVerificationSession = () => {
    if (
      verificationVersion !== currentAttempt ||
      window.marveaAuth?.currentUser?.uid !== sessionUID
    ) {
      throw new Error("account-session-changed");
    }
  };

  const task = (async () => {
    window.marveaAccountReady = false;
    window.marveaUsernameReady = false;

    if (!window.marveaDB) {
      throw new Error("firestore-unavailable");
    }

    assertVerificationSession();

    const username = (user.displayName || "")
      .trim()
      .toLowerCase();

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      throw new Error("username-not-found");
    }

    
    const usernameRef = window.marveaDB
      .collection("usernames")
      .doc(username);

    let usernameDoc = await usernameRef.get();

    assertVerificationSession();

    // Recover a missing username reservation safely.
    if (!usernameDoc.exists) {
      await window.marveaDB.runTransaction(async transaction => {
        const existing = await transaction.get(usernameRef);

        if (existing.exists) {
          const existingData = existing.data();

          if (
            existingData.uid !== sessionUID ||
            existingData.username !== username
          ) {
            throw new Error("username-not-found");
          }

          return;
        }

        transaction.set(usernameRef, {
          uid: sessionUID,
          username: username,
          createdAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      });

      assertVerificationSession();

      usernameDoc = await usernameRef.get();

      assertVerificationSession();
    }

    if (!usernameDoc.exists) {
      throw new Error("username-not-found");
    }

    const usernameData = usernameDoc.data();

    if (
      usernameData.uid !== sessionUID ||
      usernameData.username !== username
    ) {
      throw new Error("username-not-found");
    }


    window.marveaUsernameReady = true;
    window.marveaAccountReady = true;
    

    hideAuthScreen();

    if (typeof initializeMarveaSecurity === "function") {
  await initializeMarveaSecurity();
}

// Refresh the active account's profile.
assertVerificationSession();

if (typeof window.refreshMarveaProfile === "function") {
  await window.refreshMarveaProfile();
}

// Refresh the active account's avatar.
assertVerificationSession();

if (typeof window.refreshMarveaProfilePhoto === "function") {
  await window.refreshMarveaProfilePhoto();
}

assertVerificationSession();

    window.marveaVerifiedUID = sessionUID;

return true;
  })();

  verificationPromise = task;

  try {
    return await task;

  } catch (error) {
    if (
      verificationVersion === currentAttempt &&
      window.marveaAuth?.currentUser?.uid === sessionUID
    ) {
      window.marveaAccountReady = false;
      window.marveaUsernameReady = false;
    }

    throw error;

  } finally {
    if (verificationPromise === task) {
      verificationPromise = null;
      verificationUid = null;
    }
  }
}


/* =================================
   ACCOUNT REGISTRATION
================================= */

async function registerMarveaAccount(email, password, username) {
  if (!window.marveaDB) {
    throw new Error("firestore-unavailable");
  }

  // Ask before any legacy local-only data can be associated with this UID.
  const legacyKeys = [
    "marvea_data_v1",
    "marvea_pin_v2",
    "marvea_profile_v1",
    "marvea_bouquet_v2",
    "marvea_bouquet_archive_v1",
    "marvea_bouquet_colors_v1"
  ];
  const hasLegacyData = legacyKeys.some(key =>
    localStorage.getItem(key) !== null
  );
  const transferApproved = hasLegacyData && (typeof window.marveaConfirm === "function"
    ? await window.marveaConfirm({
        title: "Transfer existing MARVÉA data?",
        message: "Existing local data was found on this device. Transfer the existing PIN and local entries to this new account? Cancel starts this account empty. Your old local data will not be deleted.",
        confirmText: "TRANSFER",
        cancelText: "START EMPTY"
      })
    : window.confirm("Transfer your existing PIN and local entries to this new account?"));

  localStorage.setItem(
    "marvea_legacy_transfer_opt_in_v1",
    transferApproved ? "1" : "0"
  );

  let credential;
  try {
    credential = await auth.createUserWithEmailAndPassword(
      email,
      password
    );
  } catch (error) {
    localStorage.removeItem("marvea_legacy_transfer_opt_in_v1");
    throw error;
  }

  const user = credential.user;
  // Bind the one-time consent to this exact Firebase UID.
  if (transferApproved) {
    localStorage.setItem("marvea_legacy_transfer_opt_in_v1", user.uid);
  } else {
    localStorage.removeItem("marvea_legacy_transfer_opt_in_v1");
  }
  resetMarveaRuntimeForAccount(user.uid);
  let usernameReservationAttempted = false;

  try {
    await user.updateProfile({
      displayName: username
    });

    if (auth.currentUser?.uid !== user.uid) {
      throw new Error("account-session-changed");
    }

    const usernameRef = window.marveaDB
      .collection("usernames")
      .doc(username);

    usernameReservationAttempted = true;

    await window.marveaDB.runTransaction(async transaction => {
      const existing = await transaction.get(usernameRef);

      if (existing.exists) {
        throw new Error("username-taken");
      }

      transaction.set(usernameRef, {
        uid: user.uid,
        username: username,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    });

    if (auth.currentUser?.uid !== user.uid) {
      throw new Error("account-session-changed");
    }

    await verifyMarveaUser(user);

    return true;

  } catch (error) {
    console.error("MARVÉA registration error:", error);

    const preserveAccount =
      usernameReservationAttempted &&
      error.message !== "username-taken";

    if (auth.currentUser?.uid === user.uid) {
      window.marveaAccountReady = false;
      window.marveaUsernameReady = false;

      if (window.MARVEA_SYNC) {
        window.MARVEA_SYNC.clearSession();
      }
    }

    if (preserveAccount) {
      // Preserve the account because the username transaction
      // may already have committed.
      try {
        if (auth.currentUser?.uid === user.uid) {
          await auth.signOut();
        }
      } catch (signOutError) {
        console.error(
          "Registration sign-out error:",
          signOutError
        );
      }

      throw error;
    }

    // No username reservation was attempted, or the username
    // was confirmed to belong to another account.
    try {
      if (auth.currentUser?.uid === user.uid) {
        await user.delete();
      }
    } catch (deleteError) {
      console.error("Account cleanup failed:", deleteError);

      try {
        if (auth.currentUser?.uid === user.uid) {
          await auth.signOut();
        }
      } catch (signOutError) {
        console.error(signOutError);
      }
    }

    throw error;
  }
}


/* =================================
   SIGN IN
================================= */

async function signInMarveaAccount(email, password) {
  const credential = await auth.signInWithEmailAndPassword(
    email,
    password
  );

  const sessionUID = credential.user.uid;
  resetMarveaRuntimeForAccount(sessionUID);

  try {
    await verifyMarveaUser(credential.user);

    if (
      auth.currentUser?.uid !== sessionUID ||
      !window.marveaAccountReady ||
      !window.marveaUsernameReady
    ) {
      throw new Error("account-session-changed");
    }

    return true;

  } catch (error) {
    if (auth.currentUser?.uid === sessionUID) {
      window.marveaAccountReady = false;
      window.marveaUsernameReady = false;

      if (window.MARVEA_SYNC) {
        window.MARVEA_SYNC.clearSession();
      }

      try {
        await auth.signOut();
      } catch (signOutError) {
        console.error(
          "Sign out after verification failure:",
          signOutError
        );
      }
    }

    throw error;
  }
}

/* =================================
   AUTH FORM SUBMISSION
================================= */

authForm.addEventListener("submit", async event => {
  event.preventDefault();

  if (authSubmit.disabled || authFlowBusy) return;

  const email = authEmail.value.trim();
  const password = authPassword.value;

  authMessage.textContent = "";
  authSubmit.disabled = true;
  authFlowBusy = true;

  try {
    if (authMode === "signup") {
      const username = authUsername.value.trim().toLowerCase();

      if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        throw new Error("invalid-username");
      }

      await registerMarveaAccount(email, password, username);
    } else {
      await signInMarveaAccount(email, password);
    }

    authPassword.value = "";

  } catch (error) {
    console.error("MARVÉA authentication error:", error);

    authMessage.textContent = getAuthErrorMessage(error);
    showAuthScreen();

  } 
  finally {
  authFlowBusy = false;
  authSubmit.disabled = false;

  await processPendingMarveaAuthState();
  }
});


/* =================================
   SWITCH SIGN IN / SIGN UP
================================= */

authSwitch.addEventListener("click", () => {
  if (authFlowBusy || authSubmit.disabled) return;

  setAuthMode(authMode === "signin" ? "signup" : "signin");
});



/* =================================
   FIREBASE AUTH STATE
================================= */

async function handleMarveaAuthState(user) {

  const eventUID = user?.uid || null;
  resetMarveaRuntimeForAccount(eventUID);

  // Skip an account that has already completed verification.
  if (
    eventUID &&
    eventUID === window.marveaVerifiedUID &&
    auth.currentUser?.uid === eventUID &&
    window.marveaAccountReady &&
    window.marveaUsernameReady
  ) {
    return;
  }

  const currentVersion = ++authStateVersion;

  // Invalidate previous verification attempts.
  verificationVersion++;
  verificationPromise = null;
  verificationUid = null;

  // Clear the previous account's verified state.
  window.marveaVerifiedUID = null;
  window.marveaAccountReady = false;
  window.marveaUsernameReady = false;

  // Clear the previous account's sync session.
  if (window.MARVEA_SYNC) {
    window.MARVEA_SYNC.clearSession();
  }

  if (!user) {
    showAuthScreen();
    setAuthMode("signin");
    return;
  }

  try {
    await verifyMarveaUser(user);

    if (
      currentVersion !== authStateVersion ||
      auth.currentUser?.uid !== eventUID
    ) {
      return;
    }

  } catch (error) {

    if (
      currentVersion !== authStateVersion ||
      auth.currentUser?.uid !== eventUID
    ) {
      return;
    }

    console.error(
      "Username verification failed:",
      error
    );

    window.marveaAccountReady = false;
    window.marveaUsernameReady = false;
    window.marveaVerifiedUID = null;

    if (window.MARVEA_SYNC) {
      window.MARVEA_SYNC.clearSession();
    }

    authMessage.textContent =
      getAuthErrorMessage(error);

    showAuthScreen();
  }
}


/* =================================
   PENDING AUTH STATE PROCESSOR
================================= */

async function processPendingMarveaAuthState() {

  if (authFlowBusy || processingAuthState) return;

  processingAuthState = true;

  try {

    while (hasPendingAuthState && !authFlowBusy) {

      const pendingUser = pendingAuthStateUser;

      pendingAuthStateUser = null;
      hasPendingAuthState = false;

      await handleMarveaAuthState(pendingUser);
    }

  } finally {
    processingAuthState = false;
  }
}

/* =================================
   FIREBASE AUTH STATE LISTENER
================================= */

auth.onAuthStateChanged(user => {
  pendingAuthStateUser = user;
  hasPendingAuthState = true;

  processPendingMarveaAuthState();
});

/* =================================
   SIGN OUT — ACCOUNT ISOLATION
================================= */

async function signOutMarvea(mode = "signout") {
  if (!window.marveaAuth) {
    if (typeof window.marveaConfirm === "function") await window.marveaConfirm({ title: "Authentication unavailable", message: "Firebase authentication is unavailable.", confirmText: "OK", cancelText: "CLOSE" });
    return;
  }

  if (authFlowBusy) return;

  const switching = mode === "switch";
  const approved = typeof window.marveaConfirm === "function"
    ? await window.marveaConfirm({
        title: switching ? "Switch account?" : "Sign out of MARVÉA?",
        message: switching
          ? "Your current vault will lock and its active sync session will be cleared. Your account data remains saved."
          : "Your current vault will lock and you will return to the sign-in screen.",
        confirmText: switching ? "SWITCH ACCOUNT" : "SIGN OUT",
        danger: true
      })
    : window.confirm(switching ? "Switch account?" : "Sign out?");
  if (!approved) return;

  authFlowBusy = true;

  try {
    const signingOutUID = auth.currentUser?.uid;

    if (!signingOutUID) {
      throw new Error("no-active-account");
    }

    // Verify that the same account is still active.
    if (auth.currentUser?.uid !== signingOutUID) {
      throw new Error("account-session-changed");
    }

    // Sign out first. If this fails, preserve the current session.
    await auth.signOut();

    // Invalidate previous verification attempts.
    authStateVersion++;
    verificationVersion++;

    verificationPromise = null;
    verificationUid = null;

    window.marveaAccountReady = false;
    window.marveaUsernameReady = false;
    window.marveaVerifiedUID = null;

    if (window.MARVEA_SYNC) {
      window.MARVEA_SYNC.clearSession();
    }

    if (typeof window.resetMarveaPinRuntime === "function") {
      window.resetMarveaPinRuntime(null);
    } else {
      if (typeof clearBackgroundLock === "function") {
        clearBackgroundLock();
      }
      pinUnlocked = false;
      securityInitialized = false;
    }

    if (typeof emptyData === "function") {
      data = emptyData();
    }

    activeMarveaRuntimeUID = null;

    showAuthScreen();
    setAuthMode("signin");

    console.log("MARVÉA account signed out safely.");

  } catch (error) {
    console.error("MARVÉA sign out error:", error);
    if (typeof window.marveaConfirm === "function") await window.marveaConfirm({ title: "Unable to sign out", message: error.message, confirmText: "OK", cancelText: "CLOSE" });

  } 
  finally {
  authFlowBusy = false;

  await processPendingMarveaAuthState();
  }
}


/* =================================
   CHANGE ACCOUNT USERNAME
================================= */

window.updateMarveaUsername = async function(nextUsername) {
  const user = auth.currentUser;
  const newUsername = String(nextUsername || "")
    .trim()
    .toLowerCase();

  if (!user || !user.uid) {
    throw new Error("invalid-user");
  }

  if (!window.marveaDB) {
    throw new Error("firestore-unavailable");
  }

  if (!/^[a-z0-9_]{3,20}$/.test(newUsername)) {
    throw new Error("invalid-username");
  }

  const sessionUID = user.uid;
  const oldUsername = String(user.displayName || "")
    .trim()
    .toLowerCase();

  const assertSameSession = () => {
    if (auth.currentUser?.uid !== sessionUID) {
      throw new Error("account-session-changed");
    }
  };

  assertSameSession();

  if (!window.marveaAccountReady || !window.marveaUsernameReady) {
    throw new Error("account-not-ready");
  }

  if (newUsername === oldUsername) {
    return true;
  }

  const usernames = window.marveaDB.collection("usernames");
  const newRef = usernames.doc(newUsername);
  const oldRef = oldUsername ? usernames.doc(oldUsername) : null;
  let createdNewReservation = false;

  try {
    await window.marveaDB.runTransaction(async transaction => {
      const existing = await transaction.get(newRef);

      if (existing.exists) {
        const existingData = existing.data() || {};
        if (existingData.uid !== sessionUID || existingData.username !== newUsername) {
          throw new Error("username-taken");
        }
        return;
      }

      transaction.set(newRef, {
        uid: sessionUID,
        username: newUsername,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      createdNewReservation = true;
    });

    assertSameSession();

    await user.updateProfile({ displayName: newUsername });
    assertSameSession();

  } catch (error) {
    // Release only the reservation created by this attempt.
    if (createdNewReservation && auth.currentUser?.uid === sessionUID) {
      try {
        const reserved = await newRef.get();
        if (reserved.exists && reserved.data()?.uid === sessionUID) {
          await newRef.delete();
        }
      } catch (cleanupError) {
        console.error("Username reservation rollback failed:", cleanupError);
      }
    }
    throw error;
  }

  // Firebase Auth now points to the new username. Remove the old
  // directory entry only when it belongs to this same account.
  if (oldRef) {
    try {
      assertSameSession();
      const oldDoc = await oldRef.get();
      assertSameSession();
      if (oldDoc.exists && oldDoc.data()?.uid === sessionUID) {
        await oldRef.delete();
      }
    } catch (cleanupError) {
      // The new username is already active; do not roll it back here.
      console.error("Old username cleanup failed:", cleanupError);
    }
  }

  assertSameSession();
  return true;
};

window.signOutMarvea = signOutMarvea;

