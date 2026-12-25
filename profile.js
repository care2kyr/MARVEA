

/* =================================
   MARVÉA — PROFILE SYSTEM
   MULTI-ACCOUNT PROFILE STORAGE
   IndexedDB Photo Storage
================================= */

const PROFILE_STORAGE_KEY = "marvea_profile_v1";
const PROFILE_MIGRATION_KEY =
  "marvea_profile_legacy_migrated_v1";

const PROFILE_PHOTO_MIGRATION_KEY =
  "marvea_profile_photo_legacy_migrated_v1";

const PROFILE_DB_NAME = "marvea_profile_db";
const PROFILE_STORE = "profileAssets";

let profilePhotoURL = null;
let profileDBPromise = null;

function getProfileUID() {
  const uid = window.marveaAuth?.currentUser?.uid;

  if (!uid) {
    throw new Error("No signed-in account.");
  }

  return uid;
}

function getAccountProfileKey() {
  const uid = getProfileUID();
  const accountKey = `${PROFILE_STORAGE_KEY}_${uid}`;

  if (localStorage.getItem(accountKey) !== null) {
    return accountKey;
  }

  const legacyProfile = localStorage.getItem(PROFILE_STORAGE_KEY);
  const migratedTo = localStorage.getItem(PROFILE_MIGRATION_KEY);
  const transferApproved =
    localStorage.getItem("marvea_legacy_transfer_opt_in_v1") === uid;

  if (transferApproved && !migratedTo && legacyProfile !== null) {
    localStorage.setItem(accountKey, legacyProfile);
    localStorage.setItem(PROFILE_MIGRATION_KEY, uid);
  }

  return accountKey;
}

function getAccountPhotoKey() {
  return `avatar_${getProfileUID()}`;
}





/* =================================
   PROFILE THEMES
================================= */

const PROFILE_THEMES = {
  midnight: {
    bg: "#101b2b",
    text: "#f7f3ec",
    secondary: "#c9a96e",
    quote: "#e8dcc7"
  },

  navy: {
    bg: "#1c2b40",
    text: "#f7f3ec",
    secondary: "#c9a96e",
    quote: "#e8dcc7"
  },

  cream: {
    bg: "#f7f3ec",
    text: "#101b2b",
    secondary: "#99968e",
    quote: "#1c2b40"
  },

  champagne: {
    bg: "#e8dcc7",
    text: "#302719",
    secondary: "#8b7657",
    quote: "#5e4d35"
  },

  sage: {
    bg: "#dce5d7",
    text: "#263629",
    secondary: "#71836c",
    quote: "#405342"
  },

  blue: {
    bg: "#dce6ed",
    text: "#263746",
    secondary: "#71899c",
    quote: "#40586a"
  },

  blush: {
    bg: "#eadde0",
    text: "#49343a",
    secondary: "#a77d87",
    quote: "#76515d"
  },

  lavender: {
    bg: "#e6e0ed",
    text: "#393347",
    secondary: "#9184a8",
    quote: "#5d526f"
  },

  taupe: {
    bg: "#d8cbbd",
    text: "#40362e",
    secondary: "#8b7765",
    quote: "#625143"
  }
};


/* =================================
   INDEXEDDB
================================= */

function openProfileDB() {
  if (profileDBPromise) return profileDBPromise;

  profileDBPromise = new Promise((resolve, reject) => {

    const request = indexedDB.open(
      PROFILE_DB_NAME,
      1
    );

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(PROFILE_STORE)) {
        db.createObjectStore(PROFILE_STORE);
      }
    };

    request.onsuccess = () => {
      resolve(request.result);
    };

    request.onerror = () => {
      profileDBPromise = null;
      reject(request.error);
    };

  });

  return profileDBPromise;
}


/* =================================
   LEGACY AVATAR MIGRATION
================================= */

function assertProfileSession(uid) {
  if (getProfileUID() !== uid) {
    throw new Error("Account session changed. Photo operation cancelled.");
  }
}

async function migrateLegacyProfilePhoto(uid = getProfileUID()) {
  assertProfileSession(uid);

  const accountKey = `avatar_${uid}`;
  const db = await openProfileDB();

  assertProfileSession(uid);

  const transaction = db.transaction(
    PROFILE_STORE,
    "readonly"
  );

  const store = transaction.objectStore(PROFILE_STORE);
  const accountRequest = store.get(accountKey);
  const legacyRequest = store.get("avatar");

  const results = await new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve({
        accountPhoto: accountRequest.result || null,
        legacyPhoto: legacyRequest.result || null
      });
    };

    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });

  assertProfileSession(uid);

  if (results.accountPhoto) {
    return results.accountPhoto;
  }

  const migratedTo = localStorage.getItem(
    PROFILE_PHOTO_MIGRATION_KEY
  );

  const transferApproved =
    localStorage.getItem("marvea_legacy_transfer_opt_in_v1") === uid;

  if (results.legacyPhoto && transferApproved && !migratedTo) {
    assertProfileSession(uid);

    await new Promise((resolve, reject) => {
      const writeTransaction = db.transaction(
        PROFILE_STORE,
        "readwrite"
      );

      writeTransaction.objectStore(PROFILE_STORE).put(
        results.legacyPhoto,
        accountKey
      );

      writeTransaction.oncomplete = resolve;
      writeTransaction.onerror = () =>
        reject(writeTransaction.error);
      writeTransaction.onabort = () =>
        reject(writeTransaction.error);
    });

    assertProfileSession(uid);

    localStorage.setItem(
      PROFILE_PHOTO_MIGRATION_KEY,
      uid
    );

    return results.legacyPhoto;
  }

  return null;
}

async function saveProfilePhoto(file) {
  const uid = getProfileUID();

  await migrateLegacyProfilePhoto(uid);
  assertProfileSession(uid);

  const db = await openProfileDB();
  assertProfileSession(uid);

  const photoKey = `avatar_${uid}`;

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      PROFILE_STORE,
      "readwrite"
    );

    transaction.objectStore(PROFILE_STORE).put(file, photoKey);

    transaction.oncomplete = () => resolve(true);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function loadProfilePhoto() {
  const uid = getProfileUID();

  await migrateLegacyProfilePhoto(uid);
  assertProfileSession(uid);

  const db = await openProfileDB();
  assertProfileSession(uid);

  const photoKey = `avatar_${uid}`;

  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      PROFILE_STORE,
      "readonly"
    );

    const request = transaction.objectStore(PROFILE_STORE).get(photoKey);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function deleteProfilePhoto() {
  const uid = getProfileUID();

  await migrateLegacyProfilePhoto(uid);
  assertProfileSession(uid);

  const db = await openProfileDB();
  assertProfileSession(uid);

  const photoKey = `avatar_${uid}`;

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
   PHOTO DISPLAY
================================= */

function displayProfilePhoto(file, preview, placeholder) {

  if (profilePhotoURL) {
    URL.revokeObjectURL(profilePhotoURL);
    profilePhotoURL = null;
  }

  if (!file) {
    preview.removeAttribute("src");
    preview.hidden = true;
    placeholder.hidden = false;
    return;
  }

  profilePhotoURL = URL.createObjectURL(file);

  preview.src = profilePhotoURL;
  preview.hidden = false;
  placeholder.hidden = true;
}


/* =================================
   PROFILE INITIALIZATION
================================= */

document.addEventListener("DOMContentLoaded", async () => {

  const photoInput =
    document.getElementById("profilePhotoInput");

  const photoPreview =
    document.getElementById("profilePhotoPreview");

  const photoPlaceholder =
    document.getElementById("profileAvatarPlaceholder");

  const displayName =
    document.getElementById("profileDisplayName");

  const username =
    document.getElementById("profileUsername");

  const editButton =
    document.getElementById("editProfileBtn");

  const editOverlay =
    document.getElementById("editProfileOverlay");

  const designOverlay =
    document.getElementById("profileDesignOverlay");

  const nameInput =
    document.getElementById("editDisplayName");

  const usernameInput =
    document.getElementById("editUsername");

  const usernameMessage =
    document.getElementById("usernameMessage");

  const cancelEdit =
    document.getElementById("cancelProfileEdit");

  const saveEdit =
    document.getElementById("saveProfileEdit");

  const openDesign =
    document.getElementById("openProfileDesign");

  const cancelDesign =
    document.getElementById("cancelProfileDesign");

  const saveDesign =
    document.getElementById("saveProfileDesign");

  const quoteInput =
    document.getElementById("profileQuote");

  const quotePreview =
    document.getElementById("profileQuotePreview");

  const quoteSuggestions =
    document.getElementById("quoteSuggestions");

  const card =
    document.querySelector(".account-profile");

  const cardQuote =
    document.getElementById("profileCardQuote");

  const themeButtons =
    document.querySelectorAll(".profile-theme");


  if (
    !photoInput || !photoPreview || !photoPlaceholder ||
    !displayName || !username || !editButton ||
    !editOverlay || !designOverlay ||
    !nameInput || !usernameInput || !usernameMessage ||
    !cancelEdit || !saveEdit ||
    !openDesign || !cancelDesign || !saveDesign ||
    !quoteInput || !quotePreview || !quoteSuggestions ||
    !card || !cardQuote
  ) {
    console.error("MARVÉA profile elements are missing.");
    return;
  }


  let profile = {
    displayName: "",
    username: "",
    theme: "cream",
    quote: ""
  };

  let selectedTheme = "cream";


/* =================================
   PROFILE DEFAULTS
================================= */

function generateTemporaryDisplayName() {
  const number = Math.floor(Math.random() * 100)
    .toString()
    .padStart(2, "0");

  return `marvea${number}`;
}

function resetProfile() {
  profile = {
    displayName: generateTemporaryDisplayName(),
    username: window.marveaAuth?.currentUser?.displayName || "",
    theme: "cream",
    quote: ""
  };

  saveProfileData(profile);
}


/* =================================
   LOAD SAVED PROFILE
================================= */

function loadProfile() {
  try {
    const profileKey = getAccountProfileKey();
    const saved = JSON.parse(localStorage.getItem(profileKey) || "null");
    const firebaseUsername =
      window.marveaAuth?.currentUser?.displayName || "";

    const displayNameValue =
      typeof saved?.displayName === "string" &&
      saved.displayName.trim() &&
      saved.displayName !== "Your name"
        ? saved.displayName.trim()
        : generateTemporaryDisplayName();

    profile = {
      displayName: displayNameValue,
      username: firebaseUsername || saved?.username || "",
      theme: PROFILE_THEMES[saved?.theme] ? saved.theme : "cream",
      quote: typeof saved?.quote === "string" ? saved.quote : ""
    };

    // Persist the generated name once so refreshes never randomize it.
    saveProfileData(profile);
    return;

  } catch (error) {
    console.error("Unable to load account profile:", error);
  }

  renderProfile();
}

  /* =================================
     SAVE PROFILE DATA
  ================================= */

  function saveProfileData(updatedProfile) {

    const accountKey = getAccountProfileKey();

localStorage.setItem(
  accountKey,
  JSON.stringify(updatedProfile)
);
    
    profile = updatedProfile;

    renderProfile();

    if (
      window.MARVEA_SYNC &&
      window.MARVEA_SYNC.isReady() &&
      !window.MARVEA_SYNC.isApplyingRemote()
    ) {
      window.MARVEA_SYNC.markLocalChange();
    }

    return true;
  }


  /* =================================
     APPLY CARD DESIGN
  ================================= */

  function applyTheme(themeName) {

    const theme =
      PROFILE_THEMES[themeName] ||
      PROFILE_THEMES.cream;

    card.style.backgroundColor = theme.bg;
    card.dataset.theme = themeName;

    displayName.style.color = theme.text;
    username.style.color = theme.secondary;
    cardQuote.style.color = theme.quote;

    selectedTheme = themeName;

    themeButtons.forEach(button => {

      button.classList.toggle(
        "active",
        button.dataset.theme === themeName
      );

    });

    updateQuotePreview();
  }


  /* =================================
     DISPLAY PROFILE
  ================================= */

  function renderProfile() {

    displayName.textContent =
      profile.displayName;

    username.textContent =
      profile.username
        ? "@" + profile.username
        : "@username";

    applyTheme(profile.theme);

    cardQuote.textContent = profile.quote;

    cardQuote.hidden = !profile.quote.trim();
  }


  /* =================================
   PUBLIC PROFILE REFRESH
================================= */

window.refreshMarveaProfile = function() {
  try {
    const profileKey = getAccountProfileKey();
    const saved = JSON.parse(localStorage.getItem(profileKey) || "null");
    const firebaseUsername =
      window.marveaAuth?.currentUser?.displayName || "";

    profile = {
      displayName:
        typeof saved?.displayName === "string" &&
        saved.displayName.trim() &&
        saved.displayName !== "Your name"
          ? saved.displayName.trim()
          : generateTemporaryDisplayName(),
      // Firebase Auth is authoritative after a username change.
      username: firebaseUsername || saved?.username || "",
      theme: PROFILE_THEMES[saved?.theme] ? saved.theme : "cream",
      quote: typeof saved?.quote === "string" ? saved.quote : ""
    };

    saveProfileData(profile);
    return true;

  } catch (error) {
    console.error("Profile refresh failed:", error);
    return false;
  }
};

  /* =================================
     QUOTE PREVIEW
  ================================= */

  function updateQuotePreview() {

    const theme =
      PROFILE_THEMES[selectedTheme] ||
      PROFILE_THEMES.cream;

    quotePreview.textContent =
      quoteInput.value.trim() ||
      "Some things are meant to be treasured.";

    quotePreview.style.color = theme.quote;

    const preview = document.querySelector(
      ".profile-style-preview"
    );

    if (preview) {

      preview.style.backgroundColor = theme.bg;
      preview.dataset.theme = selectedTheme;
      preview.style.borderColor = theme.secondary;

    }
  }



  /* =================================
     RESTORE PHOTO
  ================================= */

window.refreshMarveaProfilePhoto = async function() {
  try {
    const refreshUID = getProfileUID();

    const savedPhoto = await loadProfilePhoto();

    // Prevent an old account's photo from appearing
    // after the active account changes.
    if (getProfileUID() !== refreshUID) {
      return false;
    }

    displayProfilePhoto(
      savedPhoto,
      photoPreview,
      photoPlaceholder
    );

    return true;

  } catch (error) {
    console.error(
      "Profile photo refresh failed:",
      error
    );

    return false;
  }
};

window.clearMarveaProfilePhoto = function() {
  if (profilePhotoURL) {
    URL.revokeObjectURL(profilePhotoURL);
    profilePhotoURL = null;
  }

  displayProfilePhoto(
    null,
    photoPreview,
    photoPlaceholder
  );

  if (photoInput) {
    photoInput.value = "";
  }
};

// Initial display before account authentication.
displayProfilePhoto(
  null,
  photoPreview,
  photoPlaceholder
);


  /* =================================
     PHOTO UPLOAD
  ================================= */

  photoInput.addEventListener("change", async event => {

    const file = event.target.files?.[0];

    if (!file) return;

    if (!file.type.startsWith("image/")) {

      window.toast?.("Please choose an image.");

      photoInput.value = "";
      return;
    }

    if (file.size > 5 * 1024 * 1024) {

      window.toast?.("Please choose an image smaller than 5 MB.");

      photoInput.value = "";
      return;
    }

    try {

      await saveProfilePhoto(file);

      displayProfilePhoto(
        file,
        photoPreview,
        photoPlaceholder
      );

      if (
        window.MARVEA_SYNC &&
        window.MARVEA_SYNC.isReady()
      ) {
        window.MARVEA_SYNC.markLocalChange();
      }

    } catch (error) {

      console.error(
        "Unable to save profile photo:",
        error
      );

      window.toast?.("Unable to save photo. Please try again.");

    }

    photoInput.value = "";
  });


  /* =================================
     OPEN EDIT PROFILE
  ================================= */

  editButton.addEventListener("click", () => {

    nameInput.value = profile.displayName;

    usernameInput.value = profile.username;

    usernameMessage.textContent =
      "Use 3–20 letters, numbers, or underscores.";

    editOverlay.hidden = false;
  });


  /* =================================
     CLOSE EDIT PROFILE
  ================================= */

  function closeEditModal() {
    editOverlay.hidden = true;
  }

  cancelEdit.addEventListener(
    "click",
    closeEditModal
  );

  editOverlay.addEventListener("click", event => {

    if (event.target === editOverlay) {
      closeEditModal();
    }

  });


  /* =================================
     USERNAME FORMAT
  ================================= */

  usernameInput.addEventListener("input", () => {

    usernameInput.value = usernameInput.value
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "")
      .slice(0, 20);

    usernameMessage.textContent =
      "Use 3–20 letters, numbers, or underscores.";

  });


  /* =================================
     SAVE PROFILE DETAILS
  ================================= */

  saveEdit.addEventListener("click", async () => {

    const newName = nameInput.value.trim();
    const newUsername = usernameInput.value.trim().toLowerCase();

    if (!newName) {
      usernameMessage.textContent = "Please enter your display name.";
      nameInput.focus();
      return;
    }

    if (!/^[a-z0-9_]{3,20}$/.test(newUsername)) {
      usernameMessage.textContent =
        "Username must be 3–20 letters, numbers, or underscores.";
      usernameInput.focus();
      return;
    }

    if (saveEdit.disabled) return;
    saveEdit.disabled = true;
    usernameMessage.textContent = "Saving profile…";

    try {
      const currentUsername =
        window.marveaAuth?.currentUser?.displayName || profile.username;

      if (newUsername !== currentUsername) {
        if (typeof window.updateMarveaUsername !== "function") {
          throw new Error("username-update-unavailable");
        }
        await window.updateMarveaUsername(newUsername);
      }

      const updatedProfile = {
        ...profile,
        displayName: newName,
        username: window.marveaAuth?.currentUser?.displayName || newUsername
      };

      saveProfileData(updatedProfile);
      closeEditModal();

    } catch (error) {
      console.error("Unable to save profile:", error);
      const code = error.code || error.message;
      if (code === "username-taken") {
        usernameMessage.textContent = "This username is already taken.";
      } else if (code === "invalid-username") {
        usernameMessage.textContent = "Please enter a valid username.";
      } else if (code === "account-session-changed") {
        usernameMessage.textContent = "Your account changed. Please sign in again.";
      } else {
        usernameMessage.textContent = "Unable to save changes. Please check your connection and try again.";
      }
    } finally {
      saveEdit.disabled = false;
    }
  });


  /* =================================
     OPEN DESIGN MODAL
  ================================= */

  openDesign.addEventListener("click", () => {

    selectedTheme = profile.theme;

    quoteInput.value = profile.quote;

    applyTheme(selectedTheme);
    updateQuotePreview();

    editOverlay.hidden = true;
    designOverlay.hidden = false;

  });


  /* =================================
     CLOSE DESIGN MODAL
  ================================= */

  function closeDesignModal() {

    designOverlay.hidden = true;
    editOverlay.hidden = false;

  }

  cancelDesign.addEventListener(
    "click",
    closeDesignModal
  );

  designOverlay.addEventListener("click", event => {

    if (event.target === designOverlay) {
      closeDesignModal();
    }

  });


  /* =================================
     SELECT THEME
  ================================= */

  themeButtons.forEach(button => {

    button.addEventListener("click", () => {

      const themeName = button.dataset.theme;

      if (!PROFILE_THEMES[themeName]) return;

      selectedTheme = themeName;

      applyTheme(selectedTheme);

    });

  });


  /* =================================
     QUOTE INPUT
  ================================= */

  quoteInput.addEventListener(
    "input",
    updateQuotePreview
  );


  /* =================================
     QUOTE SUGGESTIONS
  ================================= */

  quoteSuggestions.addEventListener("change", () => {

    if (!quoteSuggestions.value) return;

    quoteInput.value = quoteSuggestions.value;

    updateQuotePreview();

  });


  /* =================================
     SAVE DESIGN
  ================================= */

  saveDesign.addEventListener("click", () => {

    const updatedProfile = {
      ...profile,
      theme: selectedTheme,
      quote: quoteInput.value.trim().slice(0, 120)
    };

    try {

      saveProfileData(updatedProfile);

      designOverlay.hidden = true;
      editOverlay.hidden = true;

    } catch (error) {

      console.error(
        "Unable to save profile design:",
        error
      );

      window.toast?.("Unable to save design. Please try again.");

    }

  });


  /* =================================
     INITIAL LOAD
  ================================= */

  loadProfile();

});


console.log("MARVÉA MULTI-ACCOUNT PROFILE SYSTEM LOADED");
