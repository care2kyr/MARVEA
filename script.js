
/* =================================
   MARVÉA — LOCAL APP STORAGE
   ACCOUNT-SPECIFIC STORAGE
================================= */


/* =================================
   SHARED CUSTOM DIALOG
================================= */
window.__marveaConfirmQueue = window.__marveaConfirmQueue || Promise.resolve();

window.marveaConfirm = function(options = {}) {
  const showDialog = () => new Promise(resolve => {
    const overlay = document.getElementById("marveaDialogOverlay");
    const title = document.getElementById("marveaDialogTitle");
    const message = document.getElementById("marveaDialogMessage");
    const confirm = document.getElementById("marveaDialogConfirm");
    const cancel = document.getElementById("marveaDialogCancel");

    if (!overlay || !title || !message || !confirm || !cancel) {
      console.error("MARVÉA confirmation dialog is missing from index.html.");
      window.toast?.("Confirmation window is unavailable. Please reload MARVÉA and try again.");
      resolve(false);
      return;
    }

    // Keep the dialog outside transformed/stacked app panels on mobile and desktop.
    if (overlay.parentElement !== document.body) document.body.appendChild(overlay);
    Object.assign(overlay.style, { position: "fixed", inset: "0", zIndex: "2147483000" });

    title.textContent = options.title || "Are you sure?";
    message.textContent = options.message || "";
    confirm.textContent = options.confirmText || "CONFIRM";
    cancel.textContent = options.cancelText || "CANCEL";
    confirm.classList.toggle("danger", !!options.danger);

    let settled = false;
    const previousFocus = document.activeElement;
    const finish = value => {
      if (settled) return;
      settled = true;
      overlay.classList.remove("open");
      overlay.setAttribute("aria-hidden", "true");
      confirm.removeEventListener("click", yes);
      cancel.removeEventListener("click", no);
      document.removeEventListener("keydown", onKeydown);
      if (previousFocus && typeof previousFocus.focus === "function") {
        try { previousFocus.focus({ preventScroll: true }); } catch (_) {}
      }
      resolve(value);
    };
    const yes = () => finish(true);
    const no = () => finish(false);
    const onKeydown = event => {
      if (event.key === "Escape") { event.preventDefault(); no(); }
    };

    confirm.addEventListener("click", yes);
    cancel.addEventListener("click", no);
    document.addEventListener("keydown", onKeydown);
    overlay.classList.add("open");
    overlay.setAttribute("aria-hidden", "false");
    requestAnimationFrame(() => confirm.focus({ preventScroll: true }));
  });

  const queued = window.__marveaConfirmQueue.then(showDialog, showDialog);
  window.__marveaConfirmQueue = queued.then(() => undefined, () => undefined);
  return queued;
};

window.marveaPrompt = function(options = {}) {
  return new Promise(resolve => {
    const overlay = document.getElementById("marveaInputOverlay");
    const title = document.getElementById("marveaInputTitle");
    const message = document.getElementById("marveaInputMessage");
    const input = document.getElementById("marveaInputValue");
    const ok = document.getElementById("marveaInputConfirm");
    const cancel = document.getElementById("marveaInputCancel");
    if (!overlay || !input || !ok || !cancel) { resolve(null); return; }
    title.textContent = options.title || "A little detail";
    message.textContent = options.message || "";
    input.type = options.type || "text";
    input.value = options.value || "";
    input.placeholder = options.placeholder || "";
    input.minLength = options.minLength || 0;
    input.maxLength = options.maxLength || 120;
    input.autocomplete = options.autocomplete || "off";
    ok.textContent = options.confirmText || "SAVE";
    overlay.classList.add("open"); overlay.setAttribute("aria-hidden", "false");
    const finish = value => {
      overlay.classList.remove("open"); overlay.setAttribute("aria-hidden", "true");
      ok.removeEventListener("click", yes); cancel.removeEventListener("click", no);
      input.removeEventListener("keydown", keydown); resolve(value);
    };
    const yes = () => finish(input.value);
    const no = () => finish(null);
    const keydown = e => { if (e.key === "Enter") yes(); if (e.key === "Escape") no(); };
    ok.addEventListener("click", yes); cancel.addEventListener("click", no); input.addEventListener("keydown", keydown);
    setTimeout(() => input.focus(), 60);
  });
};

const DATA_STORAGE_KEY = "marvea_data_v1";

const ACCOUNT_DATA_MIGRATION_KEY =
  "marvea_account_data_migrated_v1";
const LEGACY_TRANSFER_OPT_IN_KEY =
  "marvea_legacy_transfer_opt_in_v1";

function getAccountStorageKey(baseKey) {
  const uid = window.marveaAuth?.currentUser?.uid;

  if (!uid) {
    throw new Error("No signed-in account.");
  }

  return `${baseKey}_${uid}`;
}

let data = {
  photos: [],
  journal: [],
  keepsakes: [],
  dates: [],
  journalBooks: [],
  gardenPlants: []
};

let currentType = "";
let editingId = null;
let toastTimer = null;
let keepsakeView = "mine";
let journalView = "mine";
let pendingShareKeepsakeId = null;


/* =================================
   DATA STORAGE
================================= */

function emptyData() {
  return {
    photos: [],
    journal: [],
    keepsakes: [],
    dates: [],
    journalBooks: [],
    gardenPlants: []
  };
}

function isValidData(value) {
  return value &&
    Array.isArray(value.photos) &&
    Array.isArray(value.journal) &&
    Array.isArray(value.keepsakes) &&
    Array.isArray(value.dates);
}


/* =================================
   JOURNAL STORAGE — INDEXEDDB
   Account-scoped, free browser storage
================================= */
const MARVEA_JOURNAL_DB = "marvea_journal_store_v1";
const MARVEA_JOURNAL_STORE = "journals";

function openMarveaJournalDB() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("IndexedDB is not supported by this browser."));
      return;
    }
    const request = indexedDB.open(MARVEA_JOURNAL_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MARVEA_JOURNAL_STORE)) {
        db.createObjectStore(MARVEA_JOURNAL_STORE, { keyPath: "uid" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not open journal storage."));
    request.onblocked = () => reject(new Error("Journal storage upgrade is blocked by another MARVÉA tab."));
  });
}

async function marveaReadJournal(uid) {
  const db = await openMarveaJournalDB();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(MARVEA_JOURNAL_STORE, "readonly");
      const req = tx.objectStore(MARVEA_JOURNAL_STORE).get(uid);
      req.onsuccess = () => resolve(Array.isArray(req.result?.journal) ? req.result.journal : null);
      req.onerror = () => reject(req.error || new Error("Could not read journals."));
    });
  } finally { db.close(); }
}

async function marveaWriteJournal(uid, journal) {
  const db = await openMarveaJournalDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(MARVEA_JOURNAL_STORE, "readwrite");
      tx.objectStore(MARVEA_JOURNAL_STORE).put({ uid, journal });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Could not save journals."));
      tx.onabort = () => reject(tx.error || new Error("Journal save was cancelled."));
    });
  } finally { db.close(); }
}

async function marveaDeleteJournal(uid) {
  const db = await openMarveaJournalDB();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(MARVEA_JOURNAL_STORE, "readwrite");
      tx.objectStore(MARVEA_JOURNAL_STORE).delete(uid);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("Could not clear journal storage."));
      tx.onabort = () => reject(tx.error || new Error("Journal storage clear was cancelled."));
    });
  } finally { db.close(); }
}

async function marveaGetCompleteDataForSync(uid) {
  const journal = await marveaReadJournal(uid);
  return { ...data, journal: journal ?? data.journal };
}

async function loadData() {
  try {
    const uid = window.marveaAuth?.currentUser?.uid;
    if (!uid) throw new Error("No signed-in account.");

    const accountKey = getAccountStorageKey(DATA_STORAGE_KEY);
    let saved = localStorage.getItem(accountKey);

    if (saved === null && localStorage.getItem(LEGACY_TRANSFER_OPT_IN_KEY) === uid) {
      const legacyData = localStorage.getItem(DATA_STORAGE_KEY);
      const migratedTo = localStorage.getItem(ACCOUNT_DATA_MIGRATION_KEY);
      if (legacyData !== null && !migratedTo) {
        const parsedLegacy = JSON.parse(legacyData);
        if (!isValidData(parsedLegacy)) throw new Error("Existing local data is invalid.");
        // Do not remove the legacy source until IndexedDB migration is complete.
        saved = legacyData;
      }
    }

    let parsed = saved ? JSON.parse(saved) : emptyData();
    if (!isValidData(parsed)) throw new Error("Invalid saved data.");
    if (!Array.isArray(parsed.journalBooks)) parsed.journalBooks = [];
    if (!Array.isArray(parsed.gardenPlants)) parsed.gardenPlants = [];

    const storedJournal = await marveaReadJournal(uid);
    if (storedJournal !== null) {
      parsed.journal = storedJournal;
    } else {
      // First-run migration: copy old journal entries to IndexedDB before
      // shrinking localStorage. Original data remains intact if this fails.
      const oldJournal = Array.isArray(parsed.journal) ? parsed.journal : [];
      await marveaWriteJournal(uid, oldJournal);
      parsed.journal = oldJournal;
    }

    const compact = { ...parsed, journal: [] };
    localStorage.setItem(accountKey, JSON.stringify(compact));
    if (saved !== null && localStorage.getItem(LEGACY_TRANSFER_OPT_IN_KEY) === uid) {
      localStorage.setItem(ACCOUNT_DATA_MIGRATION_KEY, uid);
    }
    data = parsed;
    return true;
  } catch (error) {
    console.error("Data loading/migration failed:", error);
    toast("Unable to load journal storage. Your original data has been kept.");
    return false;
  }
}


let marveaLastSaveError = null;

async function saveData() {
  marveaLastSaveError = null;
  try {
    if (!isValidData(data)) throw new Error("Invalid app data.");
    const uid = window.marveaAuth?.currentUser?.uid;
    if (!uid) throw new Error("No signed-in account.");

    // Save journals separately first; roll them back if the compact app record fails.
    const previousJournal = await marveaReadJournal(uid);
    await marveaWriteJournal(uid, data.journal);
    try {
      const accountKey = getAccountStorageKey(DATA_STORAGE_KEY);
      const compact = { ...data, journal: [] };
      localStorage.setItem(accountKey, JSON.stringify(compact));
    } catch (storageError) {
      if (previousJournal === null) await marveaDeleteJournal(uid);
      else await marveaWriteJournal(uid, previousJournal);
      throw storageError;
    }

    if (window.MARVEA_SYNC && window.MARVEA_SYNC.isReady() &&
        !window.MARVEA_SYNC.isApplyingRemote()) {
      window.MARVEA_SYNC.markLocalChange();
    }
    return true;
  } catch (error) {
    marveaLastSaveError = error;
    console.error("Data save failed:", error);
    toast(error?.name === "QuotaExceededError"
      ? "Browser storage is full. Your previous journals are preserved."
      : "Unable to save. Please try again.");
    return false;
  }
}

// localStorage has a much smaller practical limit than the 5 MB upload limit.
// Keep imported gallery photos visually clear while reducing oversized data URLs.
function compressImportedPhoto(dataUrl, maxSide = 1440, quality = 0.78) {
  return new Promise((resolve, reject) => {
    if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/")) {
      resolve(dataUrl);
      return;
    }

    const image = new Image();
    image.onload = () => {
      try {
        const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const width = Math.max(1, Math.round(image.naturalWidth * scale));
        const height = Math.max(1, Math.round(image.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Image compression is unavailable.");
        context.drawImage(image, 0, 0, width, height);

        let result = canvas.toDataURL("image/webp", quality);
        if (!result.startsWith("data:image/webp")) {
          result = canvas.toDataURL("image/jpeg", quality);
        }
        resolve(result);
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(new Error("A gallery photo in this backup could not be processed."));
    image.src = dataUrl;
  });
}

async function prepareImportedDataForStorage(importedData) {
  const prepared = JSON.parse(JSON.stringify(importedData));
  let serialized = JSON.stringify(prepared);

  // Aim below the common mobile-browser localStorage quota, accounting for
  // UTF-16 storage and other MARVÉA account keys already present on-device.
  const targetChars = 1800000;
  if (serialized.length <= targetChars) return prepared;

  for (let index = 0; index < prepared.photos.length && serialized.length > targetChars; index++) {
    const photo = prepared.photos[index];
    if (!photo || typeof photo.image !== "string" || !photo.image.startsWith("data:image/")) continue;
    const originalLength = photo.image.length;
    photo.image = await compressImportedPhoto(photo.image);
    if (photo.image.length > originalLength) {
      // Keep the original if the browser's encoder did not make it smaller.
      photo.image = importedData.photos[index].image;
    }
    serialized = JSON.stringify(prepared);
  }

  if (serialized.length > targetChars) {
    throw new Error("The restored memories are still too large for this phone's browser storage after photo optimization. Existing data was kept safe.");
  }

  return prepared;
}

/* =================================
   APP LOCK
================================= */


function lockVault() {
  data = emptyData();

  closeFab();
  closeModal();
  closeViewer();

  // Clear the previous account's avatar from the screen.
  if (typeof window.clearMarveaProfilePhoto === "function") {
    window.clearMarveaProfilePhoto();
  }

  const containers = [
    "homeRecent",
    "galleryGrid",
    "journalList",
    "keepsakeList",
    "dateList"
  ];

  containers.forEach(id => {
    const element = document.getElementById(id);
    if (element) element.innerHTML = "";
  });
}

/* =================================
   APP INITIALIZATION
================================= */


window.startMarveaApp = async function() {
  const loaded = await loadData();

  if (!loaded) {
    return false;
  }

  renderAll();
  startSharedJournalRealtime();
  return true;
};



/* =================================
   NAVIGATION
================================= */

function showPage(pageName) {
  document.querySelectorAll(".page").forEach(page => {
    page.classList.remove("active");
  });

  const selectedPage = document.getElementById(pageName);

  if (selectedPage) {
    selectedPage.classList.add("active");
  }

  document.querySelectorAll(".nav-btn").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.page === pageName
    );
  });

  closeFab();
  renderAll();
  startSharedJournalRealtime();

  window.scrollTo({
    top: 0,
    behavior: "smooth"
  });
}


/* =================================
   FLOATING MENU
================================= */

function toggleFab() {
  document.getElementById("fabMenu")?.classList.toggle("open");
}

function closeFab() {
  document.getElementById("fabMenu")?.classList.remove("open");
}

document.addEventListener("click", function(event) {
  const menu = document.getElementById("fabMenu");
  const fab = document.querySelector(".fab");

  if (
    menu &&
    fab &&
    !menu.contains(event.target) &&
    !fab.contains(event.target)
  ) {
    menu.classList.remove("open");
  }
});


/* =================================
   ENTRY KEYS
================================= */

function getKey(type) {
  const keys = {
    photo: "photos",
    journal: "journal",
    keepsake: "keepsakes",
    date: "dates"
  };

  return keys[type];
}

/* =================================
   MODAL
================================= */

function openModal(type, id = null) {
  currentType = type;
  editingId = id;

  closeFab();

  const key = getKey(type);
  const item = id
    ? data[key].find(entry => entry.id === id)
    : null;

  const fields = document.getElementById("modalFields");
  const title = document.getElementById("modalTitle");

  let html = "";

  if (type === "photo") {
    title.textContent = item ? "Edit photograph" : "Add photograph";

    html = `
      <div class="field">
        <label>PHOTO TITLE</label>
        <input name="title" maxlength="100" required
          placeholder="A moment worth keeping"
          value="${escapeAttr(item?.title || "")}">
      </div>

      <div class="field">
        <label>CAPTION</label>
        <textarea name="text" maxlength="2000"
          placeholder="Write something about this photo...">${escapeHtml(item?.text || "")}</textarea>
      </div>

      <div class="field">
        <label>CHOOSE PHOTO</label>
        <input type="file" name="image" accept="image/*"
          ${item ? "" : "required"}>
      </div>

      ${item ? `<p class="subtitle">Choose a new photo only if you want to replace the current one.</p>` : ""}
    `;
  }

  if (type === "journal") {
    title.textContent = item ? "Edit journal" : "Write something";

    html = `
      <div class="field">
        <label>TITLE</label>
        <input name="title" maxlength="100" required
          placeholder="A thought to remember"
          value="${escapeAttr(item?.title || "")}">
      </div>

      <div class="field">
        <label>BOOK</label>
        <select name="bookId" class="journal-book-select">
          <option value="">Unsorted pages</option>
          ${data.journalBooks.map(book => `<option value="${escapeAttr(book.id)}" ${item?.bookId === book.id ? "selected" : ""}>${escapeHtml(book.title)}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>YOUR WORDS</label>
        <textarea name="text" maxlength="12000" required
          placeholder="Write your thoughts here...">${escapeHtml(item?.text || "")}</textarea>
      </div>
    `;
  }

  if (type === "keepsake") {
    title.textContent = item ? "Edit keepsake" : "Save a keepsake";

    html = `
      <div class="field">
        <label>TITLE</label>
        <input name="title" maxlength="100" required
          placeholder="Something special"
          value="${escapeAttr(item?.title || "")}">
      </div>

      <div class="field">
        <label>MEMORY</label>
        <textarea name="text" maxlength="12000" required
          placeholder="Why is this worth keeping?">${escapeHtml(item?.text || "")}</textarea>
      </div>
    `;
  }

  if (type === "date") {
    title.textContent = item ? "Edit important date" : "Add an important date";

    html = `
      <div class="field">
        <label>OCCASION</label>
        <input name="title" maxlength="100" required
          placeholder="A special day"
          value="${escapeAttr(item?.title || "")}">
      </div>

      <div class="field">
        <label>DATE</label>
        <input type="date" name="date" required
          value="${escapeAttr(item?.date || "")}">
      </div>

      <div class="field">
        <label>NOTE</label>
        <textarea name="text" maxlength="2000"
          placeholder="A little note about this day...">${escapeHtml(item?.text || "")}</textarea>
      </div>
    `;
  }

  fields.innerHTML = html;

  document.querySelector(".primary-btn").textContent =
    item ? "SAVE CHANGES" : "SAVE TO MARVÉA";

  document.getElementById("modalOverlay").classList.add("open");
}

function closeModal() {
  document.getElementById("modalOverlay").classList.remove("open");
  document.getElementById("entryForm").reset();
  document.getElementById("modalFields").innerHTML = "";

  editingId = null;
  currentType = "";
}

function overlayClose(event) {
  if (event.target.id === "modalOverlay") {
    closeModal();
  }
}


/* =================================
   SAVE ENTRY
================================= */

async function saveEntry(event) {
  event.preventDefault();

  const form = event.target;
  const formData = new FormData(form);

  const title = String(formData.get("title") || "").trim();
  const text = String(formData.get("text") || "").trim();

  if (!title) {
    toast("Please enter a title.");
    return;
  }

  const key = getKey(currentType);
  if (!key) return;

  const oldItem = editingId
    ? data[key].find(item => item.id === editingId)
    : null;

  const entry = {
    id: editingId || Date.now().toString(),
    title,
    text,
    created: oldItem?.created || new Date().toISOString()
  };
  if (currentType === "journal") entry.bookId = String(formData.get("bookId") || "");

  if (currentType === "date") {
    entry.date = String(formData.get("date") || "");

    if (!entry.date) {
      toast("Please choose a date.");
      return;
    }
  }

  if (currentType === "photo") {
    entry.image = oldItem?.image || "";

    const file = form.querySelector('input[name="image"]')?.files?.[0];

    if (file) {
      if (!file.type.startsWith("image/")) {
        toast("Please select an image.");
        return;
      }

      if (file.size > 5 * 1024 * 1024) {
        toast("Please choose a photo under 5 MB.");
        return;
      }

      try {
        entry.image = await readImage(file);
      } catch {
        toast("Unable to read this photo.");
        return;
      }
    }

    if (!entry.image) {
      toast("Please choose a photo.");
      return;
    }
  }

  await finishSave(key, entry);
}

function readImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Image read failed"));

    reader.readAsDataURL(file);
  });
}

async function finishSave(key, entry) {
  const previousId = editingId;

  const oldData = [...data[key]];

  if (previousId) {
    const index = data[key].findIndex(item => item.id === previousId);

    if (index !== -1) {
      data[key][index] = entry;
    }
  } else {
    data[key].unshift(entry);
  }

  const success = await saveData();

  if (!success) {
    data[key] = oldData;
    return;
  }

  closeModal();
  renderAll();
  toast("Saved to MARVÉA.");
}


/* =================================
   DELETE ENTRY
================================= */

let pendingDelete = null;

function deleteEntry(type, id) {
  const key = getKey(type);
  if (!key) return;

  const item = data[key].find(entry => entry.id === id);
  if (!item) return;

  pendingDelete = { type, id };

  document.getElementById("deleteConfirmOverlay")
    .classList.add("open");
}

function closeDeleteConfirm() {
  document.getElementById("deleteConfirmOverlay")
    .classList.remove("open");

  pendingDelete = null;
}

async function confirmDeleteEntry() {
  if (!pendingDelete) return;

  const { type, id } = pendingDelete;
  const key = getKey(type);

  if (!key) return;

  const oldData = [...data[key]];

  data[key] = data[key].filter(item => item.id !== id);

  const success = await saveData();

  if (!success) {
    data[key] = oldData;
    closeDeleteConfirm();
    return;
  }

  closeDeleteConfirm();
  renderAll();
  toast("Entry deleted.");
}


/* =================================
   RENDER EVERYTHING
================================= */


const MARVEA_SECRET_BOUQUET_ASSETS = Object.freeze([
  { id: "classic-red-roses", name: "Classic Red Roses" },
  { id: "lavender-dreams", name: "Lavender Dreams" },
  { id: "lavender-hydrangea-roses", name: "Lavender Hydrangea" },
  { id: "lily-rose-hydrangea", name: "Lily & Hydrangea" },
  { id: "pastel-garden-mix", name: "Pastel Garden Mix" },
  { id: "peach-pink-mix", name: "Peach & Pink Mix" },
  { id: "pink-lily-romance", name: "Pink Lily Romance" },
  { id: "sunflower-garden", name: "Sunflower Garden" },
  { id: "white-lily-blue-hydrangea", name: "White Lily & Blue Hydrangea" },
  { id: "peach-rose-carnation", name: "Peach Rose & Carnation" },
  { id: "lavender-lisianthus", name: "Lavender Lisianthus" },
  { id: "pink-gerbera-garden", name: "Pink Gerbera Garden" },
  { id: "tulip-fields", name: "Tulip Fields" },
  { id: "pink-yellow-lilies", name: "Pink & Yellow Lilies" },
  { id: "peony-hydrangea-dream", name: "Peony Hydrangea Dream" },
]);

function normalizeSecretBouquetId(value) {
  return MARVEA_SECRET_BOUQUET_ASSETS.some(item => item.id === value)
    ? value
    : "pastel-garden-mix";
}

function createSecretBouquetArtwork(bouquetId = "pastel-garden-mix") {
  const safeId = normalizeSecretBouquetId(bouquetId);
  const item = MARVEA_SECRET_BOUQUET_ASSETS.find(entry => entry.id === safeId);
  return `<div class="secret-bouquet-asset-art" role="img" aria-label="${item.name}"><img src="assets/secret-bouquet-flowers/${safeId}.webp" alt="${item.name}" loading="lazy" decoding="async"></div>`;
}

function renderSecretBloomsShelf() {
  const container = document.getElementById("secretBloomsShelf");
  if (!container) return;
  const uid = window.marveaAuth?.currentUser?.uid;
  if (!uid) { container.innerHTML = '<p class="empty-message">Sign in to view your gifts.</p>'; return; }
  let items = [];
  try { items = JSON.parse(localStorage.getItem(`marvea_secret_blooms_v1_${uid}`) || "[]"); } catch (_) { items = []; }
  if (!Array.isArray(items) || !items.length) {
    container.innerHTML = '<p class="empty-message">Your gifts will appear here.</p>';
    return;
  }
  container.innerHTML = items.map((item, index) => {
    const legacyId = item.flowerType === "tulips" ? "peach-pink-mix" : item.flowerType === "lilies" ? "pink-lily-romance" : item.flowerType === "peonies" ? "lily-rose-hydrangea" : "pastel-garden-mix";
    const isCat = item.giftType === "cat";
    const catIds = ["pink-bow-kitty", "orange-party", "orange-cake", "new-year-kitty", "blue-lily-kitty", "orange-heart"];
    const catId = catIds.includes(item.catId) ? item.catId : catIds[0];
    const bouquetId = normalizeSecretBouquetId(item.bouquetId || legacyId);
    const artwork = isCat ? `<img src="assets/cat-gifts/${catId}.webp" alt="A little cat gift" loading="lazy">` : createSecretBouquetArtwork(bouquetId);
    const sender = String(item.sender || "a friend").replace(/[&<>"']/g, "");
    const date = item.receivedAt ? new Date(item.receivedAt).toLocaleDateString() : "";
    return `<button type="button" class="secret-bloom-card ${isCat ? "secret-cat-gift-card" : ""}" data-secret-gift-index="${index}" onclick="window.openSecretBloomGift?.(${index});" aria-label="Open gift from ${sender}"><div class="secret-bloom-art">${artwork}</div><p class="secret-bloom-sender">FROM · @${sender}</p><time class="secret-bloom-date">${date}</time></button>`;
  }).join("");
}

function openSecretBloomGift(index) {
  // One modal at a time; tapping a card repeatedly must not stack windows.
  if (document.getElementById("secretGiftDetailOverlay")) return;
  const uid = window.marveaAuth?.currentUser?.uid;
  if (!uid) return;
  let items = [];
  try { items = JSON.parse(localStorage.getItem(`marvea_secret_blooms_v1_${uid}`) || "[]"); } catch (_) { items = []; }
  const item = Array.isArray(items) ? items[index] : null;
  if (!item) return;

  const paperOptions = ["classic", "blush", "lavender", "blue", "sage", "rose"];
  const paper = paperOptions.includes(item.paper) ? item.paper : "classic";
  const safe = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const isCat = item.giftType === "cat";
  const catIds = ["pink-bow-kitty", "orange-party", "orange-cake", "new-year-kitty", "blue-lily-kitty", "orange-heart"];
  const catId = catIds.includes(item.catId) ? item.catId : catIds[0];
  const giftArtwork = isCat ? `<img class="secret-cat-gift-detail-art" src="assets/cat-gifts/${catId}.webp" alt="A little cat gift">` : createSecretBouquetArtwork(item.bouquetId);
  const overlay = document.createElement("div");
  overlay.id = "secretGiftDetailOverlay";
  overlay.className = "secret-gift-detail-overlay";
  overlay.innerHTML = `
    <section class="secret-gift-detail" role="dialog" aria-modal="true" aria-label="${isCat ? "Cat gift" : "Bouquet gift"}">
      <button type="button" class="secret-gift-detail-close" aria-label="Close gift">×</button>
      <div class="secret-bloom-art">${giftArtwork}</div>
      <p class="mail-eyebrow">A GIFT FOR YOU · FROM @${safe(item.sender || "a friend")}</p>
      <article class="mail-letter-sheet paper-${paper}">
        <div class="mail-letter-decoration" aria-hidden="true"></div>
        <h3>${safe(item.subject || "A letter for you")}</h3>
        <p class="mail-letter-body">${safe(item.body || "").replace(/\n/g, "<br>")}</p>
      </article>
    </section>`;

  // Do not lock document scrolling: a stale modal must never freeze other tabs.
  overlay.style.cssText = "position:fixed;inset:0;z-index:99999;display:grid;place-items:center;overflow:auto;padding:18px 12px;background:rgba(12,18,27,.78);backdrop-filter:blur(8px);";
  const panel = overlay.querySelector(".secret-gift-detail");
  if (panel) panel.style.cssText = "position:relative;width:min(100%,520px);max-height:calc(100dvh - 36px);overflow:auto;padding:22px 16px 18px;border:1px solid rgba(197,166,109,.65);border-radius:20px;background:linear-gradient(145deg,#fffaf2,#f1e7d7);box-shadow:0 24px 70px rgba(0,0,0,.32);";
  const closeButton = overlay.querySelector(".secret-gift-detail-close");
  if (closeButton) closeButton.style.cssText = "position:sticky;top:0;float:right;z-index:2;width:36px;height:36px;border:1px solid rgba(120,100,70,.25);border-radius:50%;background:#fffaf2;color:#263449;font-size:24px;line-height:1;cursor:pointer;";
  document.body.appendChild(overlay);

  const onKeyDown = event => {
    if (event.key === "Escape" && overlay.isConnected) close();
  };
  const close = () => {
    if (!overlay.isConnected) return;
    overlay.remove();
    document.removeEventListener("keydown", onKeyDown);
  };
  overlay.querySelector(".secret-gift-detail-close")?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    close();
  });
  overlay.addEventListener("click", event => {
    if (event.target === overlay) close();
  });
  document.addEventListener("keydown", onKeyDown);
}

window.openSecretBloomGift = openSecretBloomGift;

if (!window.__marveaSecretGiftCardClickBound) {
  window.__marveaSecretGiftCardClickBound = true;
  // Capture phase ensures another component cannot swallow the card tap first.
  document.addEventListener("click", event => {
    const card = event.target.closest?.("[data-secret-gift-index]");
    if (!card || document.getElementById("secretGiftDetailOverlay")) return;
    event.preventDefault();
    event.stopPropagation();
    openSecretBloomGift(Number(card.dataset.secretGiftIndex));
  }, true);
}

window.createSecretBouquetArtwork = createSecretBouquetArtwork;
window.renderSecretBloomsShelf = renderSecretBloomsShelf;

function renderAll() {
  renderHome();
  renderGallery();
  renderJournal();
  if (journalView === "shared") {
    const tab = document.querySelector('[data-journal-view="shared"]');
    if (tab) {
      delete tab.dataset.newShared;
      tab.removeAttribute("aria-label");
    }
    void renderSharedJournals();
  }
  renderKeepsakes();
  if (keepsakeView === "shared") {
    const tab = document.querySelector('[data-keepsake-view="shared"]');
    if (tab) { delete tab.dataset.newShared; tab.removeAttribute("aria-label"); }
    void renderSharedKeepsakes();
  }
  renderMemoryGarden();
  renderBouquet();
  renderBouquetArchive();
  renderSecretBloomsShelf();
}





/* =================================
   MEMORY GARDEN
================================= */
const GARDEN_FLOWERS = {
  lily: { name: "Lily" },
  tulip: { name: "Tulip" },
  daisy: { name: "Daisy" },
  sunflower: { name: "Sunflower" },
  lavender: { name: "Lavender" }
};
const GARDEN_STAGES = ["seed", "sprout", "tall", "bud", "bloom"];
const GARDEN_FLOWER_ART = {
  lily: "lily", tulip: "pink-lily", daisy: "daisy",
  sunflower: "sunflower", lavender: "lavender"
};

function gardenToday(value = new Date()) {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}

function openGardenPlanting() {
  if (document.getElementById("gardenPlantingPanel")) return;
  const panel = document.createElement("div");
  panel.id = "gardenPlantingPanel";
  panel.className = "garden-planting-panel";
  panel.innerHTML = `
    <div class="garden-panel-heading"><div><span class="garden-kicker">A NEW BEGINNING</span><h3>Choose your seed</h3></div><button type="button" class="garden-close" onclick="document.getElementById('gardenPlantingPanel')?.remove()">×</button></div>
    <div class="garden-flower-choices">
      ${Object.entries(GARDEN_FLOWERS).map(([key,flower]) => `<button type="button" class="garden-flower-choice" onclick="startGardenPlanting('${key}')"><img class="garden-choice-image" src="assets/garden/flowers/${GARDEN_FLOWER_ART[key] || "lily"}.webp" alt=""><b>${flower.name}</b></button>`).join("")}
    </div>
    <p class="garden-panel-note">Your little planting ceremony will begin after you choose.</p>`;
  document.getElementById("memoryGardenCollection")?.prepend(panel);
}

async function startGardenPlanting(type) {
  if (!GARDEN_FLOWERS[type] || window.marveaGardenPlantingBusy) return;
  if (!Array.isArray(data.gardenPlants)) data.gardenPlants = [];
  const alreadyPlantedToday = data.gardenPlants.some(plant =>
    plant.plantedAt && gardenToday(plant.plantedAt) === gardenToday()
  );
  if (alreadyPlantedToday) {
    document.getElementById("gardenPlantingPanel")?.remove();
    toast("You've already planted a flower today. Come back tomorrow.");
    return;
  }
  window.marveaGardenPlantingBusy = true;
  const panel = document.getElementById("gardenPlantingPanel");
  if (panel) panel.remove();
  const overlay = document.createElement("div");
  overlay.className = "garden-planting-overlay";
  overlay.innerHTML = `
    <div class="garden-planting-stage">
      <div class="garden-animation-sky" aria-hidden="true"></div>
      <div class="garden-animation-title">Planting your seed</div>
      <div class="garden-animation-ground">
        <div class="garden-animation-tool" aria-hidden="true"></div>
        <div class="garden-animation-seed" aria-hidden="true"></div>
        <div class="garden-animation-soil"></div>
        <div class="garden-animation-sprout" aria-hidden="true"><span></span><i></i><b></b></div>
        <div class="garden-animation-drops" aria-hidden="true"></div>
      </div>
      <div class="garden-animation-caption">Preparing a little patch...</div>
      <div class="garden-animation-progress"><i></i></div>
    </div>`;
  document.body.appendChild(overlay);
  const caption = overlay.querySelector(".garden-animation-caption");
  const ground = overlay.querySelector(".garden-animation-ground");
  const phases = [
    ["Digging a little hole...", "dig"],
    ["Planting your seed...", "seed"],
    ["Covering it with soil...", "cover"],
    ["Giving it a gentle drink...", "water"],
    ["A tiny sprout is waking up...", "grow"]
  ];
  try {
    for (const [message, phase] of phases) {
      caption.textContent = message;
      ground.dataset.phase = phase;
      await new Promise(resolve => setTimeout(resolve, 1050));
    }
    if (!Array.isArray(data.gardenPlants)) data.gardenPlants = [];
    const plant = {
      id: `garden_${Date.now()}_${Math.random().toString(36).slice(2,8)}`,
      type, stage: "seed", plantedAt: new Date().toISOString(),
      lastWateredAt: gardenToday(), plantingComplete: true
    };
    data.gardenPlants.push(plant);
    if (!(await saveData())) {
      data.gardenPlants.pop();
      throw new Error("Could not save your seed.");
    }
    caption.textContent = `${GARDEN_FLOWERS[type].name} seed planted!`;
    ground.dataset.phase = "done";
    await new Promise(resolve => setTimeout(resolve, 900));
  } catch (error) {
    toast(error.message || "Planting could not be saved.");
  } finally {
    overlay.remove();
    window.marveaGardenPlantingBusy = false;
    renderMemoryGarden();
  }
}

async function waterGardenPlant(id) {
  const plant = (data.gardenPlants || []).find(item => item.id === id);
  if (!plant || plant.stage === "bloom") return;
  if (plant.lastWateredAt && gardenToday(plant.lastWateredAt) === gardenToday()) {
    toast("You've watered this flower today. Come back tomorrow.");
    return;
  }
  const current = GARDEN_STAGES.indexOf(plant.stage);
  if (current < 0 || current >= GARDEN_STAGES.length - 1) return;
  const previous = plant.stage;
  const oldWatered = plant.lastWateredAt;
  plant.stage = GARDEN_STAGES[current + 1];
  plant.lastWateredAt = new Date().toISOString();
  if (!(await saveData())) {
    plant.stage = previous;
    plant.lastWateredAt = oldWatered;
    return;
  }
  renderMemoryGarden();
  toast(plant.stage === "bloom" ? "Your flower is in full bloom!" : "Your plant grew a little. See you tomorrow!");
}

async function removeGardenPlant(id) {
  const index = (data.gardenPlants || []).findIndex(plant => plant.id === id);
  if (index < 0) return;
  const approved = window.confirm("Remove this flower from your garden? This cannot be undone.");
  if (!approved) return;
  const [removed] = data.gardenPlants.splice(index, 1);
  if (!(await saveData())) {
    data.gardenPlants.splice(index, 0, removed);
    return;
  }
  renderMemoryGarden();
  toast("Flower removed from your garden.");
}

function renderMemoryGarden() {
  const stats = document.getElementById("memoryGardenStats");
  const collection = document.getElementById("memoryGardenCollection");
  if (!collection) return;
  if (!Array.isArray(data.gardenPlants)) data.gardenPlants = [];
  const plants = data.gardenPlants;
  const blooms = plants.filter(p => p.stage === "bloom").length;
  if (stats) stats.innerHTML = "";
  if (!plants.length) {
    collection.innerHTML = `<div class="garden-soil-empty"><span class="garden-empty-sprout" aria-hidden="true"></span><h3>Your garden is waiting.</h3><p>Plant your first seed and begin a little garden of your own.</p><button type="button" class="garden-empty-button" onclick="openGardenPlanting()">Plant your first seed</button></div>`;
    return;
  }
  const stageInfo = {
    seed: ["A tiny seed"],
    sprout: ["A little sprout"],
    tall: ["Growing taller"],
    bud: ["A little bud"],
    bloom: ["In full bloom", null]
  };
  collection.innerHTML = `<div class="garden-ground">
    <div class="garden-ground-heading"><div><span class="garden-kicker">YOUR GARDEN</span><h2>Growing</h2></div></div>
    <div class="garden-plants">${plants.map(plant => {
      const flower = GARDEN_FLOWERS[plant.type] || GARDEN_FLOWERS.daisy;
      const stage = GARDEN_STAGES.includes(plant.stage) ? plant.stage : "seed";
      const watered = plant.lastWateredAt && gardenToday(plant.lastWateredAt) === gardenToday();
      const artStage = stage;
      return `<article class="garden-plant garden-stage-${stage}">
        <div class="garden-plant-art garden-art-${artStage}" aria-label="${stageInfo[stage][0]}">${stage === "seed" ? `<span class="garden-seed-illustration"></span>` : `<img class="garden-stage-image" src="assets/garden/flowers/stage-${stage}.webp" alt="">`}</div>
        <strong>${flower.name}</strong><small>${stageInfo[stage][0]}</small>
        ${stage !== "bloom" ? `<button class="garden-water-button" type="button" ${watered ? "disabled" : ""} onclick="waterGardenPlant('${escapeAttr(plant.id)}')">${watered ? "Come back tomorrow" : "Water today"}</button>` : `<span class="garden-bloom-label">IN BLOOM</span>`}
        <button class="garden-remove-button" type="button" onclick="removeGardenPlant('${escapeAttr(plant.id)}')">Remove</button>
      </article>`;
    }).join("")}</div>
    <p class="garden-ground-note">Water once a day. Every visit helps your flower grow.</p>
  </div>`;
}
window.openGardenPlanting = openGardenPlanting;
window.startGardenPlanting = startGardenPlanting;
window.waterGardenPlant = waterGardenPlant;
window.removeGardenPlant = removeGardenPlant;

/* =================================
   HOME
================================= */

function renderHome() {
  const recent = [
    ...data.keepsakes.map(item => ({...item, kind: "KEEPSAKE"})),
    ...data.journal.map(item => ({...item, kind: "JOURNAL"})),
    ...data.photos.map(item => ({...item, kind: "PHOTO"}))
  ]
  .sort((a, b) => new Date(b.created) - new Date(a.created))
  .slice(0, 3);

  const container = document.getElementById("homeRecent");
  if (!container) return;

  if (!recent.length) {
    container.innerHTML = emptyState(
      "✧",
      "Nothing saved just yet",
      "Your little collection will begin here."
    );
    return;
  }

  container.innerHTML = recent.map(item => `
    <div class="journal-card">
      <div class="journal-date">${item.kind}</div>
      <h3>${escapeHtml(item.title)}</h3>
      <p>${escapeHtml((item.text || "A moment worth keeping.").slice(0, 180))}</p>
    </div>
  `).join("");
}


/* =================================
   GALLERY
================================= */

function renderGallery() {
  const container = document.getElementById("galleryGrid");
  if (!container) return;

  if (!data.photos.length) {
    container.innerHTML = emptyState(
      "▧",
      "Your gallery is waiting",
      "Add your first photograph to begin."
    );
    return;
  }

  container.innerHTML = data.photos.map(item => `
    <div class="memory-card">
      <img
        src="${item.image}"
        alt="${escapeAttr(item.title)}"
        onclick="openViewer('${escapeAttr(item.id)}')"
      >

      <div class="memory-info">
        <h3>${escapeHtml(item.title)}</h3>
        <p>${escapeHtml(item.text || "")}</p>
      </div>

      <div class="card-actions">
        <button onclick="openModal('photo','${escapeAttr(item.id)}')">EDIT</button>
        <button class="delete" onclick="deleteEntry('photo','${escapeAttr(item.id)}')">DELETE</button>
      </div>
    </div>
  `).join("");
}


/* =================================
   JOURNAL
================================= */

function renderJournal() {
  const container = document.getElementById("journalList");
  if (!container) return;
  const books = Array.isArray(data.journalBooks) ? data.journalBooks : (data.journalBooks = []);
  const bookCards = books.map(book => {
    const count = data.journal.filter(entry => entry.bookId === book.id).length;
    return `<article class="journal-book-card">
      <button type="button" class="journal-book-open" onclick="openJournalBook('${escapeAttr(book.id)}')" aria-label="Open ${escapeAttr(book.title)}">
        <span class="journal-book-icon">▤</span><strong>${escapeHtml(book.title)}</strong>
        <small>${count} ${count === 1 ? "page" : "pages"}</small>
      </button>
      <button type="button" class="journal-book-delete" onclick="deleteJournalBook('${escapeAttr(book.id)}')">DELETE BOOK</button>
    </article>`;
  }).join("");
  const loose = data.journal.filter(item => !item.bookId || !books.some(book => book.id === item.bookId));
  const looseCards = loose.map(item => journalEntryCard(item)).join("");
  container.innerHTML = `<div class="journal-library-head"><div><p class="journal-date">YOUR PERSONAL LIBRARY</p><h3>Bookshelf</h3></div><button type="button" class="journal-create-book" onclick="createJournalBook()">＋ NEW BOOK</button></div>
    <div class="journal-books-grid">${bookCards || `<p class="journal-library-empty">Create a book for your stories and memories.</p>`}</div>
    ${loose.length ? `<div class="journal-loose-pages"><h3>Unsorted pages</h3>${looseCards}</div>` : ""}`;
}

function showJournalView(view) {
  journalView = view === "shared" ? "shared" : "mine";
  const mine = document.getElementById("journalList");
  const shared = document.getElementById("sharedJournalList");
  if (mine) mine.hidden = journalView !== "mine";
  if (shared) shared.hidden = journalView !== "shared";
  document.querySelectorAll("[data-journal-view]").forEach(button =>
    button.classList.toggle("active", button.dataset.journalView === journalView)
  );
  if (journalView === "shared") void renderSharedJournals();
}
window.showJournalView = showJournalView;

function journalEntryCard(item) {
  return `<article class="journal-card journal-entry-card"><div class="journal-date">${formatDate(item.created)}</div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml((item.text || "").slice(0,150))}${(item.text || "").length > 150 ? "…" : ""}</p><div class="card-actions" style="padding:12px 0 0"><button type="button" onclick="openJournalEntry('${escapeAttr(item.id)}')">READ</button><button type="button" onclick="openModal('journal','${escapeAttr(item.id)}')">EDIT</button><button type="button" onclick="shareJournalEntry('${escapeAttr(item.id)}')">SHARE</button><button class="delete" onclick="deleteEntry('journal','${escapeAttr(item.id)}')">DELETE</button></div></article>`;
}

async function createJournalBook() {
  const title = await window.marveaPrompt({ title: "Create a journal book", message: "Give this little collection a name.", placeholder: "My collection", maxLength: 60, confirmText: "CREATE BOOK" });
  if (title === null) return;
  const clean = title.trim();
  if (!clean || clean.length > 60) { toast("Book title must be 1–60 characters."); return; }
  const book = { id: `book_${Date.now()}_${Math.random().toString(16).slice(2,8)}`, title: clean, created: new Date().toISOString() };
  data.journalBooks ||= [];
  data.journalBooks.unshift(book);
  const ok = await saveData();
  if (ok) { renderJournal(); toast("Your new journal book is ready."); }
  else data.journalBooks = data.journalBooks.filter(x => x.id !== book.id);
}
window.createJournalBook = createJournalBook;

async function deleteJournalBook(bookId) {
  const book = (data.journalBooks || []).find(item => item.id === bookId);
  if (!book) return;
  const pages = data.journal.filter(item => item.bookId === bookId);
  const approved = await window.marveaConfirm({
    title: "Delete this book?",
    message: `“${book.title}” and all ${pages.length} ${pages.length === 1 ? "page" : "pages"} inside it will be permanently deleted. This cannot be undone.`,
    confirmText: "DELETE BOOK",
    danger: true
  });
  if (!approved) return;
  const previousBooks = data.journalBooks;
  const previousJournal = data.journal;
  data.journalBooks = previousBooks.filter(item => item.id !== bookId);
  data.journal = previousJournal.filter(item => item.bookId !== bookId);
  if (!(await saveData())) {
    data.journalBooks = previousBooks;
    data.journal = previousJournal;
    toast("The book could not be deleted. Your pages were restored.");
    return;
  }
  closeJournalReader();
  renderJournal();
  toast("Book and its pages deleted.");
}
window.deleteJournalBook = deleteJournalBook;

function openJournalBook(bookId) {
  const book = (data.journalBooks || []).find(x => x.id === bookId);
  if (!book) return;
  const entries = data.journal.filter(x => x.bookId === bookId).sort((a,b) => new Date(a.created)-new Date(b.created));
  showJournalBookContents(book, entries);
}
window.openJournalBook = openJournalBook;

function showJournalBookContents(book, entries) {
  let overlay = document.getElementById("journalBookContentsOverlay");
  if (!overlay) {
    overlay = document.createElement("section");
    overlay.id = "journalBookContentsOverlay";
    overlay.className = "journal-reader-overlay journal-book-contents-overlay";
    overlay.innerHTML = `<div class="journal-reader-panel journal-book-contents-panel"><header><div class="journal-reader-heading"><p>MARVÉA JOURNAL · BOOK CONTENTS</p><h2 id="journalBookContentsTitle"></h2></div><div class="journal-reader-header-actions" id="journalBookContentsActions"></div><button type="button" class="journal-reader-close" onclick="closeJournalBookContents()" aria-label="Close book contents">×</button></header><div id="journalBookContentsList" class="journal-book-contents-list"></div></div>`;
    document.body.appendChild(overlay);
  }
  document.getElementById("journalBookContentsTitle").textContent = book.title;
  const actions = document.getElementById("journalBookContentsActions");
  if (actions) actions.innerHTML = `<button type="button" onclick="addJournalPage('${escapeAttr(book.id)}')">＋ ADD PAGE</button><button type="button" onclick="shareJournalBook('${escapeAttr(book.id)}')">SHARE BOOK</button>`;
  const list = document.getElementById("journalBookContentsList");
  list.innerHTML = entries.length ? entries.map((entry, index) => `<button type="button" class="journal-book-title-item" onclick="openJournalBookEntry('${escapeAttr(entry.id)}')"><span class="journal-book-title-number">${String(index + 1).padStart(2, "0")}</span><span class="journal-book-title-copy"><strong>${escapeHtml(entry.title || "Untitled page")}</strong><small>${formatDate(entry.created)}</small></span><span class="journal-book-title-arrow" aria-hidden="true">›</span></button>`).join("") : `<p class="journal-library-empty">This book is waiting for its first page.</p>`;
  overlay.classList.add("open");
  overlay.setAttribute("aria-hidden", "false");
}
window.closeJournalBookContents = function() { const el = document.getElementById("journalBookContentsOverlay"); if (el) { el.classList.remove("open"); el.setAttribute("aria-hidden", "true"); } };
window.openJournalBookEntry = function(id) {
  const item = data.journal.find(x => x.id === id);
  if (!item) return;
  closeJournalBookContents();
  showJournalReader(item.title, [item], item.bookId || "");
};

function openJournalEntry(id) {
  const item = data.journal.find(x => x.id === id);
  if (item) showJournalReader(item.title, [item], item.bookId || "");
}
window.openJournalEntry = openJournalEntry;

let journalReaderState = { entries: [], index: 0, bookId: "" };
function renderJournalReaderPage() {
  const { entries, index } = journalReaderState;
  const entry = entries[index];
  const pages = document.getElementById("journalReaderPages");
  if (!pages) return;
  if (!entry) {
    pages.innerHTML = `<p class="journal-library-empty">This book is waiting for its first page.</p>`;
  } else {
    pages.innerHTML = entry.mailDesign
      ? `<article class="journal-reader-page journal-page-turn"><small>PAGE ${index+1} · ${formatDate(entry.created)} · ${escapeHtml(entry.mailDesign.peer || "MARVÉA MAIL")}</small><section class="mail-letter-sheet paper-${escapeAttr(entry.mailDesign.paper || "classic")}"><div class="mail-letter-decoration" aria-hidden="true"></div><h3>${escapeHtml(entry.title)}</h3><p class="mail-letter-body">${escapeHtml(entry.text || "")}</p></section></article>`
      : `<article class="journal-reader-page journal-page-turn"><small>PAGE ${index+1} · ${formatDate(entry.created)}</small><h3>${escapeHtml(entry.title || "Untitled page")}</h3><p>${escapeHtml(entry.text || "")}</p></article>`;
  }
  const indicator = document.getElementById("journalReaderPageIndicator");
  if (indicator) indicator.textContent = entries.length ? `${index+1} / ${entries.length}` : "0 / 0";
  const prev = document.getElementById("journalReaderPrev");
  const next = document.getElementById("journalReaderNext");
  if (prev) prev.disabled = index <= 0;
  if (next) next.disabled = index >= entries.length - 1;
}
window.changeJournalPage = function(delta) {
  const total = journalReaderState.entries.length;
  journalReaderState.index = Math.max(0, Math.min(total - 1, journalReaderState.index + delta));
  renderJournalReaderPage();
};

function showJournalReader(title, entries, bookId) {
  let overlay = document.getElementById("journalReaderOverlay");
  if (!overlay) {
    overlay = document.createElement("section"); overlay.id = "journalReaderOverlay"; overlay.className = "journal-reader-overlay";
    overlay.innerHTML = `<div class="journal-reader-panel"><header><div class="journal-reader-heading"><p>MARVÉA JOURNAL</p><h2 id="journalReaderTitle"></h2></div><div class="journal-reader-header-actions" id="journalReaderActions"></div><button type="button" class="journal-reader-close" onclick="closeJournalReader()" aria-label="Close journal">×</button></header><div id="journalReaderPages"></div><footer class="journal-reader-pagination"><button type="button" id="journalReaderPrev" onclick="changeJournalPage(-1)">PREVIOUS</button><span id="journalReaderPageIndicator">1 / 1</span><button type="button" id="journalReaderNext" onclick="changeJournalPage(1)">NEXT PAGE</button></footer></div>`;
    document.body.appendChild(overlay);
  } else if (!document.getElementById("journalReaderPageIndicator")) {
    const panel = overlay.querySelector(".journal-reader-panel");
    panel.insertAdjacentHTML("beforeend", `<footer class="journal-reader-pagination"><button type="button" id="journalReaderPrev" onclick="changeJournalPage(-1)">PREVIOUS</button><span id="journalReaderPageIndicator">1 / 1</span><button type="button" id="journalReaderNext" onclick="changeJournalPage(1)">NEXT PAGE</button></footer>`);
  }
  journalReaderState = { entries: Array.isArray(entries) ? entries : [], index: 0, bookId: bookId || "" };
  document.getElementById("journalReaderTitle").textContent = title;
  renderJournalReaderPage();
  document.getElementById("journalReaderActions").innerHTML = bookId ? `<button type="button" onclick="returnToJournalBookContents('${escapeAttr(bookId)}')">ALL TITLES</button><button type="button" onclick="addJournalPage('${escapeAttr(bookId)}')">＋ ADD PAGE</button>${entries.length === 1 ? `<button type="button" onclick="shareJournalEntry('${escapeAttr(entries[0].id)}')">SHARE ENTRY</button>` : `<button type="button" onclick="shareJournalBook('${escapeAttr(bookId)}')">SHARE BOOK</button>`}` : "";
  overlay.classList.add("open"); overlay.setAttribute("aria-hidden","false");
}

window.closeJournalReader = function() { const el=document.getElementById("journalReaderOverlay"); if(el){el.classList.remove("open");el.setAttribute("aria-hidden","true");} };
window.returnToJournalBookContents = function(bookId) {
  const book = (data.journalBooks || []).find(x => x.id === bookId);
  if (!book) return;
  closeJournalReader();
  const entries = data.journal.filter(x => x.bookId === bookId).sort((a,b) => new Date(a.created)-new Date(b.created));
  showJournalBookContents(book, entries);
};
window.addJournalPage = function(bookId) { closeJournalReader(); openModal("journal"); const select=document.querySelector('#modalFields select[name="bookId"]'); if(select) select.value=bookId; };

function shareJournalEntry(id) {
  const entry = data.journal.find(x => x.id === id); if (!entry) return;
  const title = entry.title; const body = entry.text || "";
  openJournalShare(title, body);
}
window.shareJournalEntry = shareJournalEntry;
function shareJournalBook(bookId) {
  const book=(data.journalBooks||[]).find(x=>x.id===bookId); if(!book) return;
  const pages=data.journal.filter(x=>x.bookId===bookId).sort((a,b)=>new Date(a.created)-new Date(b.created));
  const body=pages.map((x,i)=>`PAGE ${i+1}: ${x.title}\n\n${x.text}`).join("\n\n──────────\n\n");
  openJournalShare(book.title, body);
}
window.shareJournalBook = shareJournalBook;
function openJournalShare(title, body) {
  const overlay=document.getElementById("shareKeepsakeOverlay"); const form=document.getElementById("shareKeepsakeForm");
  if(!overlay || !form) { toast("Secure journal sharing panel is unavailable."); return; }
  closeJournalReader();
  pendingShareKeepsakeId = null; window.pendingJournalShare = {title,body}; form.reset();
  const kicker = form.querySelector(".marvea-dialog-kicker");
  const heading = form.querySelector("h2");
  const description = form.querySelector("h2 + p");
  if (kicker) kicker.textContent = "PRIVATE JOURNAL";
  if (heading) heading.textContent = "Share a journal";
  if (description) description.textContent = "Choose a MARVÉA username. Your journal is encrypted before it is shared.";
  const submit = document.getElementById("shareKeepsakeSubmit");
  if (submit) { submit.disabled = false; submit.textContent = "SHARE JOURNAL SECURELY"; }
  overlay.classList.add("open"); overlay.setAttribute("aria-hidden","false"); document.getElementById("shareKeepsakeUsername")?.focus();
}

function renderKeepsakes() {
  const container = document.getElementById("keepsakeList");
  if (!container) return;
  if (!data.keepsakes.length) { container.innerHTML = emptyState("♡", "Nothing to keep yet", "Save a memory or a little thing that matters."); return; }
  container.innerHTML = data.keepsakes.map(item => `<article class="journal-card keepsake-card" role="button" tabindex="0" aria-label="Open keepsake: ${escapeAttr(item.title)}" onclick="openKeepsakeReader('${escapeAttr(item.id)}')" onkeydown="if(event.target===this&&(event.key==='Enter'||event.key===' ')){event.preventDefault();openKeepsakeReader('${escapeAttr(item.id)}')}"><div class="journal-date">KEEPSAKE · ${formatDate(item.created)}</div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml((item.text || "").slice(0,120))}${(item.text || "").length>120 ? "…" : ""}</p><div class="card-actions" style="padding:15px 0 0"><button type="button" onclick="event.stopPropagation();openModal('keepsake','${escapeAttr(item.id)}')">EDIT</button><button type="button" onclick="event.stopPropagation();openShareKeepsake('${escapeAttr(item.id)}')">SHARE TO MARVÉA</button><button type="button" onclick="event.stopPropagation();shareKeepsakeToPhone('${escapeAttr(item.id)}')">PHONE SHARE</button><button type="button" class="delete" onclick="event.stopPropagation();deleteEntry('keepsake','${escapeAttr(item.id)}')">DELETE</button></div></article>`).join("");
}
function openKeepsakeReader(id) {
  const item=data.keepsakes.find(x=>x.id===id); if(!item) return;
  showJournalReader(item.title,[{...item,created:item.created}],"");
}
window.openKeepsakeReader=openKeepsakeReader;


/* =================================
   KEEPSAKE SHARING — ENCRYPTED
================================= */

function showKeepsakeView(view) {
  keepsakeView = view === "shared" ? "shared" : "mine";
  const mine = document.getElementById("keepsakeList");
  const shared = document.getElementById("sharedKeepsakeList");
  if (mine) mine.hidden = keepsakeView !== "mine";
  if (shared) shared.hidden = keepsakeView !== "shared";
  document.querySelectorAll("[data-keepsake-view]").forEach(button =>
    button.classList.toggle("active", button.dataset.keepsakeView === keepsakeView)
  );
  if (keepsakeView === "shared") void renderSharedKeepsakes();
}
window.showKeepsakeView = showKeepsakeView;

async function shareKeepsakeToPhone(id) {
  const item = data.keepsakes.find(entry => entry.id === id);
  if (!item) return;
  const text = `${item.title}\n\n${item.text || ""}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: item.title, text });
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast("Keepsake copied. You can paste it into another app.");
    } else {
      await window.marveaConfirm({
        title: "Phone sharing unavailable",
        message: "This browser does not provide the phone sharing menu. You can still copy the text manually.",
        confirmText: "OK",
        cancelText: "CLOSE"
      });
    }
  } catch (error) {
    if (error?.name !== "AbortError") toast("Unable to open the phone sharing menu.");
  }
}
window.shareKeepsakeToPhone = shareKeepsakeToPhone;

function openShareKeepsake(id) {
  if (!data.keepsakes.some(item => item.id === id)) return;
  window.pendingJournalShare = null;
  pendingShareKeepsakeId = id;
  const overlay = document.getElementById("shareKeepsakeOverlay");
  const form = document.getElementById("shareKeepsakeForm");
  form?.reset();
  const kicker = form?.querySelector(".marvea-dialog-kicker");
  const heading = form?.querySelector("h2");
  const description = form?.querySelector("h2 + p");
  if (kicker) kicker.textContent = "PRIVATE KEEPSAKE";
  if (heading) heading.textContent = "Share a keepsake";
  if (description) description.textContent = "Choose a MARVÉA username. The keepsake is encrypted before it is shared.";
  const submit = document.getElementById("shareKeepsakeSubmit");
  if (submit) { submit.disabled = false; submit.textContent = "SHARE SECURELY"; }
  overlay?.classList.add("open");
  overlay?.setAttribute("aria-hidden", "false");
  document.getElementById("shareKeepsakeUsername")?.focus();
}
window.openShareKeepsake = openShareKeepsake;

function closeShareKeepsake() {
  pendingShareKeepsakeId = null;
  window.pendingJournalShare = null;
  const overlay = document.getElementById("shareKeepsakeOverlay");
  overlay?.classList.remove("open");
  overlay?.setAttribute("aria-hidden", "true");
}
window.closeShareKeepsake = closeShareKeepsake;

async function shareKeepsake(event) {
  event.preventDefault();
  const item = data.keepsakes.find(entry => entry.id === pendingShareKeepsakeId);
  const journalPayload = window.pendingJournalShare || null;
  const shareItem = item || journalPayload;
  const isJournal = !!journalPayload;
  const username = String(document.getElementById("shareKeepsakeUsername")?.value || "").trim().toLowerCase();
  if (!shareItem || !/^[a-z0-9_]{3,20}$/.test(username)) {
    toast("Enter a valid MARVÉA username.");
    return;
  }
  const button = document.getElementById("shareKeepsakeSubmit");
  const setStage = label => { if (button) { button.disabled = true; button.textContent = label; } };
  const withTimeout = (promise, label, ms = 30000) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out. Check your connection and try again.`)), ms))
  ]);
  const uid = window.marveaAuth?.currentUser?.uid;
  try {
    setStage("CHECKING ACCOUNT…");
    if (!uid || !window.marveaDB || !window.MARVEA_MAIL_CRYPTO || !window.MARVEA_MAIL_KEYS || !window.MARVEA_MAIL_TRUST) {
      throw new Error("Secure sharing is unavailable. Refresh MARVÉA and sign in again.");
    }
    if (!window.isSecureContext || !window.crypto?.subtle) throw new Error("Secure encryption is unavailable. Open MARVÉA using its HTTPS address.");
    const recipient = await withTimeout(window.MARVEA_MAIL_KEYS.lookupByUsername(username), "Recipient lookup");
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Sharing cancelled.");
    setStage("VERIFYING RECIPIENT…");
    const trust = await withTimeout(window.MARVEA_MAIL_TRUST.inspect(recipient), "Recipient verification");
    if (trust.status === "key-changed") throw new Error("Recipient identity key changed. Sharing is blocked.");
    if (trust.status === "first-use") {
      const approve = await window.marveaConfirm({
        title: "Verify recipient identity",
        message: `Recipient: @${recipient.username}\nFingerprint: ${trust.fingerprint}\n\nCompare this fingerprint through a separate trusted channel before approving.`,
        confirmText: "I VERIFIED IT"
      });
      if (!approve) throw new Error("Recipient identity was not approved.");
      await withTimeout(window.MARVEA_MAIL_TRUST.trustFirstUse(recipient), "Identity approval");
    }
    const shareBody = shareItem.text || shareItem.body || "";
    if (!shareBody.trim()) throw new Error("There is no journal text to share.");
    if (shareBody.length > 10000) throw new Error("This journal is over the 10,000-character secure sharing limit. Share individual entries instead.");
    setStage("ENCRYPTING…");
    const packet = await withTimeout(window.MARVEA_MAIL_CRYPTO.encryptForRecipient(
      { subject: shareItem.title, body: shareBody }, recipient.publicBundle
    ), "Journal encryption");
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Sharing cancelled.");
    setStage("SENDING…");
    const destinationCollection = isJournal ? "sharedJournals" : "sharedKeepsakes";
    await window.marveaDB.collection(destinationCollection).add({
      format: 1,
      senderUID: uid,
      recipientUID: recipient.uid,
      senderUsername: String(window.marveaAuth.currentUser.displayName || "member"),
      recipientUsername: recipient.username,
      packet,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed after sharing.");
    window.pendingJournalShare = null;
    closeShareKeepsake();
    toast(`${isJournal ? "Journal" : "Keepsake"} shared securely with @${recipient.username}.`);
  } catch (error) {
    console.error(`${isJournal ? "Journal" : "Keepsake"} share failed:`, error);
    toast(error.message || `Unable to share ${isJournal ? "journal" : "keepsake"}.`);
  } finally {
    if (button) { button.disabled = false; button.textContent = isJournal ? "SHARE JOURNAL SECURELY" : "SHARE SECURELY"; }
  }
}

async function renderSharedKeepsakes() {
  const container = document.getElementById("sharedKeepsakeList");
  if (!container) return;
  const uid = window.marveaAuth?.currentUser?.uid;
  if (!uid || !window.marveaDB) {
    container.innerHTML = emptyState("♡", "Sign in to view shared keepsakes", "");
    return;
  }
  container.innerHTML = '<div class="empty"><p>Loading shared keepsakes…</p></div>';
  try {
    const snapshot = await window.marveaDB.collection("sharedKeepsakes")
      .where("recipientUID", "==", uid).get();
    if (window.marveaAuth?.currentUser?.uid !== uid) return;
    const docs = snapshot.docs.sort((a,b) => {
      const av = a.data().createdAt?.toMillis?.() || 0;
      const bv = b.data().createdAt?.toMillis?.() || 0;
      return bv-av;
    });
    if (!docs.length) {
      container.innerHTML = emptyState("♡", "Nothing shared with you yet", "Keepsakes shared by other MARVÉA accounts will appear here.");
      return;
    }
    const cards = [];
    for (const doc of docs) {
      if (window.marveaAuth?.currentUser?.uid !== uid) return;
      const item = doc.data() || {};
      let senderName = String(item.senderUsername || "a MARVÉA member").replace(/[^a-z0-9_ @.-]/gi, "").slice(0,32);
      try {
        const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
        if (window.marveaAuth?.currentUser?.uid !== uid) return;
        senderName = "@" + String(sender.username || senderName).replace(/[^a-z0-9_]/gi, "").slice(0,24);
      } catch (error) { console.warn("Shared keepsake sender label unavailable.", error); }
      cards.push(`<article class="journal-card shared-keepsake-card shared-keepsake-collapsed" role="button" tabindex="0" aria-label="Open shared keepsake" onclick="openSharedKeepsake('${escapeAttr(doc.id)}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openSharedKeepsake('${escapeAttr(doc.id)}')}">
        <div class="journal-date">SHARED BY ${escapeHtml(senderName)}</div>
        <h3>A keepsake for you</h3>
        <p class="shared-keepsake-hint">Tap to open this keepsake.</p>
        <div class="card-actions"><button type="button" onclick="event.stopPropagation();saveSharedKeepsake('${escapeAttr(doc.id)}')">SAVE TO MY KEEPSAKES</button><button class="delete" type="button" onclick="event.stopPropagation();removeSharedKeepsake('${escapeAttr(doc.id)}')">REMOVE</button></div>
      </article>`);
    }
    container.innerHTML = cards.join("");
  } catch (error) {
    console.error("Shared keepsakes could not load:", error);
    container.innerHTML = emptyState("!", "Shared keepsakes unavailable", "Check your connection and Firestore sharing permissions.");
  }
}
window.renderSharedKeepsakes = renderSharedKeepsakes;

async function openSharedKeepsake(id) {
  const uid = window.marveaAuth?.currentUser?.uid;
  const transition = beginMarveaObjectReveal("letter");
  try {
    if (!uid) throw new Error("Please sign in again.");
    const ref = window.marveaDB.collection("sharedKeepsakes").doc(id);
    const doc = await ref.get();
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Opening cancelled.");
    if (!doc.exists || doc.data()?.recipientUID !== uid) throw new Error("This keepsake is not addressed to this account.");
    const item = doc.data() || {};
    const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Opening cancelled.");
    if (item.packet?.senderFingerprint !== sender.fingerprint) throw new Error("Sender identity mismatch.");
    const trust = await window.MARVEA_MAIL_TRUST.inspect(sender);
    if (trust.status === "key-changed") throw new Error("Sender identity key changed.");
    if (trust.status === "first-use") {
      const approved = await window.marveaConfirm({title:"Verify shared keepsake",message:`Shared by @${sender.username}\nFingerprint: ${trust.fingerprint}\n\nVerify this fingerprint separately before opening.`,confirmText:"I VERIFIED IT"});
      if (!approved) return;
      await window.MARVEA_MAIL_TRUST.trustFirstUse(sender);
    }
    const cryptoAPI = window.MARVEA_MAIL_CRYPTO;
    if (!cryptoAPI || typeof cryptoAPI.decryptFromSender !== "function") throw new Error("Secure Mail encryption is not ready. Refresh MARVÉA and try again.");
    const opened = await cryptoAPI.decryptFromSender(item.packet, sender.publicBundle);
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Opening cancelled.");
    markSharedKeepsakeRead(id, uid);
    showJournalReader(opened.subject || "A keepsake for you", [{title:opened.subject || "A keepsake for you",text:opened.body || "",created:item.createdAt?.toDate?.()?.toISOString?.() || new Date().toISOString()}], "");
  } catch (error) {
    console.error("Shared keepsake could not be opened.", error);
    toast(error.message || "Unable to open shared keepsake.");
  } finally { transition.finish(); }
}
window.openSharedKeepsake = openSharedKeepsake;

async function saveSharedKeepsake(id) {
  try {
    const uid = window.marveaAuth?.currentUser?.uid;
    const doc = await window.marveaDB.collection("sharedKeepsakes").doc(id).get();
    if (!doc.exists || doc.data()?.recipientUID !== uid) throw new Error("This shared item is not addressed to this account.");
    const item = doc.data();
    const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
    if (item.packet?.senderFingerprint !== sender.fingerprint) throw new Error("Sender identity mismatch.");
    const opened = await window.MARVEA_MAIL_CRYPTO.decryptFromSender(item.packet, sender.publicBundle);
    data.keepsakes.unshift({ id: `${Date.now()}_${Math.random().toString(16).slice(2)}`, title: opened.subject || "Shared keepsake", text: opened.body || "", created: new Date().toISOString(), sharedBy: sender.username });
    if (!(await saveData())) throw new Error("Could not save this keepsake.");
    renderKeepsakes();
    toast("Saved to your Keepsakes.");
  } catch (error) { toast(error.message || "Unable to save shared keepsake."); }
}
window.saveSharedKeepsake = saveSharedKeepsake;

async function removeSharedKeepsake(id) {
  const ok = await window.marveaConfirm({ title: "Remove shared keepsake?", message: "It will disappear from your Shared with Me list. This does not delete the sender's original keepsake.", confirmText: "REMOVE", danger: true });
  if (!ok) return;
  try {
    const uid = window.marveaAuth?.currentUser?.uid;
    const ref = window.marveaDB.collection("sharedKeepsakes").doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.recipientUID !== uid) throw new Error("You cannot remove this item.");
    await ref.delete();
    await renderSharedKeepsakes();
    toast("Removed from Shared with Me.");
  } catch (error) { toast(error.message || "Unable to remove shared keepsake."); }
}
window.removeSharedKeepsake = removeSharedKeepsake;

/* =================================
   JOURNAL SHARING — SEPARATE COLLECTION
================================= */

let sharedJournalUnsubscribe = null;
let sharedJournalRealtimeUID = null;
let sharedJournalRealtimePrimed = false;
let sharedJournalSeenIDs = new Set();
let pendingSharedJournalArrivalID = null;

// A successfully opened shared book is considered seen for this account on this device.
// It stays in Shared with Me, but its arrival popup will not repeat after reloads.
function sharedJournalReadKey(uid = window.marveaAuth?.currentUser?.uid) {
  return uid ? `marvea_shared_journal_read_v1_${uid}` : "";
}
function getSharedJournalReadMap(uid = window.marveaAuth?.currentUser?.uid) {
  try {
    const raw = uid ? JSON.parse(localStorage.getItem(sharedJournalReadKey(uid)) || "{}") : {};
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (_) { return {}; }
}
function isSharedJournalRead(id, uid = window.marveaAuth?.currentUser?.uid) {
  return !!getSharedJournalReadMap(uid)[id];
}
function markSharedJournalRead(id, uid = window.marveaAuth?.currentUser?.uid) {
  if (!id || !uid) return;
  const map = getSharedJournalReadMap(uid);
  map[id] = new Date().toISOString();
  try { localStorage.setItem(sharedJournalReadKey(uid), JSON.stringify(map)); }
  catch (error) { console.warn("Shared journal read state could not be saved.", error); }
}
function showSharedJournalArrival(id, username) {
  pendingSharedJournalArrivalID = id;
  const overlay = document.getElementById("journalArrivalOverlay");
  const sender = document.getElementById("journalArrivalSender");
  if (sender) sender.textContent = `FROM · @${String(username || "member").replace(/[^a-z0-9_]/gi, "").slice(0,20)}`;
  if (overlay) { overlay.classList.remove("opening"); overlay.classList.add("show"); overlay.setAttribute("aria-hidden", "false"); }
}
window.MARVEA_JOURNAL = Object.freeze({
  dismissArrival() {
    const overlay = document.getElementById("journalArrivalOverlay");
    if (overlay) { overlay.classList.remove("show", "opening"); overlay.setAttribute("aria-hidden", "true"); }
    pendingSharedJournalArrivalID = null;
  },
  async openArrivalBook() {
    const id = pendingSharedJournalArrivalID;
    if (!id) return;
    const overlay = document.getElementById("journalArrivalOverlay");
    const book = document.getElementById("journalArrivalBook");
    overlay?.classList.add("opening");
    if (book) book.disabled = true;
    // Skip the empty-page hold; the real reader performs the book-to-content reveal.
    window.MARVEA_JOURNAL.dismissArrival();
    if (book) book.disabled = false;
    await openSharedJournal(id);
  }
});

function stopSharedJournalRealtime() {
  if (sharedJournalUnsubscribe) sharedJournalUnsubscribe();
  sharedJournalUnsubscribe = null;
  sharedJournalRealtimeUID = null;
  sharedJournalRealtimePrimed = false;
  sharedJournalSeenIDs = new Set();
}

function startSharedJournalRealtime() {
  const uid = window.marveaAuth?.currentUser?.uid;
  const pinScreen = document.getElementById("pinScreen");
  const appLocked = pinScreen && window.getComputedStyle(pinScreen).display !== "none";
  if (!uid || !window.marveaDB || appLocked || document.visibilityState !== "visible") {
    stopSharedJournalRealtime();
    return;
  }
  if (sharedJournalUnsubscribe && sharedJournalRealtimeUID === uid) return;
  stopSharedJournalRealtime();
  sharedJournalRealtimeUID = uid;

  sharedJournalUnsubscribe = window.marveaDB.collection("sharedJournals")
    .where("recipientUID", "==", uid)
    .onSnapshot(snapshot => {
      if (window.marveaAuth?.currentUser?.uid !== uid) {
        stopSharedJournalRealtime();
        return;
      }

      if (!sharedJournalRealtimePrimed) {
        const now = Date.now();
        snapshot.docs.forEach(doc => {
          sharedJournalSeenIDs.add(doc.id);
          const item = doc.data() || {};
          const created = item.createdAt?.toMillis?.() || 0;
          if (created && now - created >= 0 && now - created < 10 * 60 * 1000 && item.senderUID !== uid && item.format === 1 && item.packet && !isSharedJournalRead(doc.id, uid) && !pendingSharedJournalArrivalID) {
            showSharedJournalArrival(doc.id, item.senderUsername || "member");
          }
        });
        sharedJournalRealtimePrimed = true;
        if (journalView === "shared") void renderSharedJournals();
        return;
      }

      snapshot.docChanges().forEach(change => {
        if (change.type !== "added" || sharedJournalSeenIDs.has(change.doc.id)) return;
        sharedJournalSeenIDs.add(change.doc.id);
        const item = change.doc.data() || {};
        if (item.senderUID === uid || item.format !== 1 || !item.packet || isSharedJournalRead(change.doc.id, uid)) return;
        showSharedJournalArrival(change.doc.id, item.senderUsername || "member");
        const tab = document.querySelector('[data-journal-view="shared"]');
        if (tab) {
          tab.dataset.newShared = "true";
          tab.setAttribute("aria-label", "Shared with Me — new journal received");
        }
        if (journalView === "shared") void renderSharedJournals();
      });

      if (sharedJournalSeenIDs.size > 1500) {
        sharedJournalSeenIDs = new Set(snapshot.docs.map(doc => doc.id));
      }
    }, error => {
      console.error("Shared journal notification listener failed:", error);
      stopSharedJournalRealtime();
    });
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") startSharedJournalRealtime();
  else stopSharedJournalRealtime();
});
window.addEventListener("marvea:locked", stopSharedJournalRealtime);
window.addEventListener("pagehide", stopSharedJournalRealtime);


/* =================================
   SHARED KEEPSAKE ARRIVAL NOTIFICATION
================================= */
let sharedKeepsakeUnsubscribe = null;
let sharedKeepsakeRealtimeUID = null;
let sharedKeepsakeRealtimePrimed = false;
let sharedKeepsakeSeenIDs = new Set();
let pendingSharedKeepsakeArrivalID = null;

function sharedKeepsakeReadKey(uid = window.marveaAuth?.currentUser?.uid) {
  return uid ? `marvea_shared_keepsake_read_v1_${uid}` : "";
}
function isSharedKeepsakeRead(id, uid = window.marveaAuth?.currentUser?.uid) {
  try { return !!JSON.parse(localStorage.getItem(sharedKeepsakeReadKey(uid)) || "{}")[id]; }
  catch (_) { return false; }
}
function markSharedKeepsakeRead(id, uid = window.marveaAuth?.currentUser?.uid) {
  if (!id || !uid) return;
  try {
    const map = JSON.parse(localStorage.getItem(sharedKeepsakeReadKey(uid)) || "{}");
    map[id] = new Date().toISOString();
    localStorage.setItem(sharedKeepsakeReadKey(uid), JSON.stringify(map));
  } catch (error) { console.warn("Shared keepsake read state could not be saved.", error); }
}
function showSharedKeepsakeArrival(id, username) {
  pendingSharedKeepsakeArrivalID = id;
  const overlay = document.getElementById("keepsakeArrivalOverlay");
  const sender = document.getElementById("keepsakeArrivalSender");
  if (sender) sender.textContent = `FROM · @${String(username || "member").replace(/[^a-z0-9_]/gi, "").slice(0,20)}`;
  if (overlay) { overlay.classList.remove("opening"); overlay.classList.add("show"); overlay.setAttribute("aria-hidden", "false"); }
}
window.MARVEA_KEEPSAKE = Object.freeze({
  dismissArrival() {
    const overlay = document.getElementById("keepsakeArrivalOverlay");
    if (overlay) { overlay.classList.remove("show", "opening"); overlay.setAttribute("aria-hidden", "true"); }
    pendingSharedKeepsakeArrivalID = null;
  },
  async openArrivalKeepsake() {
    const id = pendingSharedKeepsakeArrivalID;
    if (!id) return;
    window.MARVEA_KEEPSAKE.dismissArrival();
    await openSharedKeepsake(id);
  }
});
function stopSharedKeepsakeRealtime() {
  if (sharedKeepsakeUnsubscribe) sharedKeepsakeUnsubscribe();
  sharedKeepsakeUnsubscribe = null;
  sharedKeepsakeRealtimeUID = null;
  sharedKeepsakeRealtimePrimed = false;
  sharedKeepsakeSeenIDs = new Set();
}
function startSharedKeepsakeRealtime() {
  const uid = window.marveaAuth?.currentUser?.uid;
  const pinScreen = document.getElementById("pinScreen");
  const appLocked = pinScreen && window.getComputedStyle(pinScreen).display !== "none";
  if (!uid || !window.marveaDB || appLocked || document.visibilityState !== "visible") {
    stopSharedKeepsakeRealtime(); return;
  }
  if (sharedKeepsakeUnsubscribe && sharedKeepsakeRealtimeUID === uid) return;
  stopSharedKeepsakeRealtime();
  sharedKeepsakeRealtimeUID = uid;
  sharedKeepsakeUnsubscribe = window.marveaDB.collection("sharedKeepsakes")
    .where("recipientUID", "==", uid)
    .onSnapshot(snapshot => {
      if (window.marveaAuth?.currentUser?.uid !== uid) { stopSharedKeepsakeRealtime(); return; }
      if (!sharedKeepsakeRealtimePrimed) {
        const now = Date.now();
        snapshot.docs.forEach(doc => {
          sharedKeepsakeSeenIDs.add(doc.id);
          const item = doc.data() || {};
          const created = item.createdAt?.toMillis?.() || 0;
          if (created && now - created >= 0 && now - created < 10 * 60 * 1000 &&
              item.senderUID !== uid && item.format === 1 && item.packet &&
              !isSharedKeepsakeRead(doc.id, uid) && !pendingSharedKeepsakeArrivalID) {
            showSharedKeepsakeArrival(doc.id, item.senderUsername || "member");
          }
        });
        sharedKeepsakeRealtimePrimed = true;
        if (keepsakeView === "shared") void renderSharedKeepsakes();
        return;
      }
      snapshot.docChanges().forEach(change => {
        if (change.type !== "added" || sharedKeepsakeSeenIDs.has(change.doc.id)) return;
        sharedKeepsakeSeenIDs.add(change.doc.id);
        const item = change.doc.data() || {};
        if (item.senderUID === uid || item.format !== 1 || !item.packet || isSharedKeepsakeRead(change.doc.id, uid)) return;
        showSharedKeepsakeArrival(change.doc.id, item.senderUsername || "member");
        const tab = document.querySelector('[data-keepsake-view="shared"]');
        if (tab) { tab.dataset.newShared = "true"; tab.setAttribute("aria-label", "Shared with Me — new keepsake received"); }
        if (keepsakeView === "shared") void renderSharedKeepsakes();
      });
    }, error => { console.error("Shared keepsake notification listener failed:", error); stopSharedKeepsakeRealtime(); });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") startSharedKeepsakeRealtime();
  else stopSharedKeepsakeRealtime();
});
window.addEventListener("marvea:locked", stopSharedKeepsakeRealtime);
window.addEventListener("pagehide", stopSharedKeepsakeRealtime);

async function renderSharedJournals() {
  const container = document.getElementById("sharedJournalList");
  if (!container) return;
  const uid = window.marveaAuth?.currentUser?.uid;
  if (!uid || !window.marveaDB) {
    container.innerHTML = emptyState("✎", "Sign in to view shared journals", "");
    return;
  }
  container.innerHTML = '<div class="empty"><p>Loading shared journals…</p></div>';
  try {
    const snapshot = await window.marveaDB.collection("sharedJournals").where("recipientUID", "==", uid).get();
    if (window.marveaAuth?.currentUser?.uid !== uid) return;
    const docs = snapshot.docs.sort((a,b) => (b.data().createdAt?.toMillis?.() || 0) - (a.data().createdAt?.toMillis?.() || 0));
    if (!docs.length) {
      container.innerHTML = emptyState("✎", "No shared journals yet", "Journals shared with your MARVÉA account will appear here.");
      return;
    }
    const cards = [];
    for (const doc of docs) {
      if (window.marveaAuth?.currentUser?.uid !== uid) return;
      const item = doc.data() || {};
      let senderLabel = item.senderUsername ? `@${escapeHtml(item.senderUsername)}` : "A MARVÉA member";
      try {
        const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
        if (window.marveaAuth?.currentUser?.uid !== uid) return;
        senderLabel = `@${escapeHtml(sender.username || item.senderUsername || "member")}`;
      } catch (error) {
        console.warn("Shared journal sender label unavailable.", error);
      }
      cards.push(`<article class="journal-card shared-journal-card shared-journal-collapsed" role="button" tabindex="0" aria-label="Open shared journal book" onclick="openSharedJournal('${escapeAttr(doc.id)}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openSharedJournal('${escapeAttr(doc.id)}')}">
        <div class="journal-date">SHARED BY ${senderLabel}</div>
        <h3>Shared journal book</h3>
        <p class="shared-journal-hint">Tap this book to open its pages.</p>
        <div class="card-actions">
          <button class="delete" type="button" onclick="event.stopPropagation();removeSharedJournal('${escapeAttr(doc.id)}')">REMOVE</button>
        </div>
      </article>`);
    }
    container.innerHTML = cards.join("");
  } catch (error) {
    console.error("Shared journals could not load:", error);
    container.innerHTML = emptyState("!", "Shared journals unavailable", "Check your connection and the sharedJournals Firestore rules.");
  }
}
window.renderSharedJournals = renderSharedJournals;

function beginMarveaObjectReveal(kind = "book") {
  const existing = document.getElementById("marveaObjectReveal");
  existing?.remove();
  const overlay = document.createElement("div");
  overlay.id = "marveaObjectReveal";
  overlay.className = `marvea-object-reveal marvea-object-reveal-${kind}`;
  overlay.setAttribute("aria-hidden", "true");
  overlay.innerHTML = kind === "book"
    ? `<div class="marvea-reveal-book"><div class="marvea-reveal-book-pages"></div><div class="marvea-reveal-book-cover"><span>MARVÉA</span><i>✧</i></div></div>`
    : `<div class="marvea-reveal-envelope"><span class="marvea-reveal-envelope-paper"></span><span class="marvea-reveal-envelope-back"></span><span class="marvea-reveal-envelope-flap"></span><span class="marvea-reveal-envelope-seal">✦</span></div>`;
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add("is-opening"));
  let finished = false;
  return { finish() {
    if (finished) return;
    finished = true;
    overlay.classList.add("is-leaving");
    window.setTimeout(() => overlay.remove(), 220);
  }};
}

async function openSharedJournal(id) {
  const uid = window.marveaAuth?.currentUser?.uid;
  const transition = beginMarveaObjectReveal("book");
  try {
    if (!uid) throw new Error("Please sign in again.");
    const cryptoAPI = window.MARVEA_MAIL_CRYPTO;
    if (!cryptoAPI || typeof cryptoAPI.decryptFromSender !== "function") {
      throw new Error("Secure Mail encryption is not ready. Refresh MARVÉA and try again.");
    }
    const doc = await window.marveaDB.collection("sharedJournals").doc(id).get();
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Opening cancelled.");
    if (!doc.exists || doc.data()?.recipientUID !== uid) throw new Error("This journal is not addressed to this account.");
    const item = doc.data() || {};
    const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Opening cancelled.");
    if (item.packet?.senderFingerprint !== sender.fingerprint) throw new Error("Sender identity mismatch.");
    const trust = await window.MARVEA_MAIL_TRUST.inspect(sender);
    if (trust.status === "key-changed") throw new Error("Sender identity key changed.");
    if (trust.status === "first-use") {
      const approved = await window.marveaConfirm({title:"Verify journal sender",message:`Shared by @${sender.username}\nFingerprint: ${trust.fingerprint}\n\nVerify this fingerprint separately before opening.`,confirmText:"I VERIFIED IT"});
      if (!approved) return;
      await window.MARVEA_MAIL_TRUST.trustFirstUse(sender);
    }
    const opened = await cryptoAPI.decryptFromSender(item.packet, sender.publicBundle);
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Opening cancelled.");
    const created = item.createdAt?.toDate?.()?.toISOString?.() || new Date().toISOString();
    const rawBody = String(opened.body || "");
    const sharedPages = rawBody.includes("\n\n──────────\n\n")
      ? rawBody.split(/\n\n──────────\n\n/).map((part, i) => {
          const match = part.match(/^PAGE\s+\d+:\s*([^\n]+)\n\n([\s\S]*)$/i);
          return { title: match?.[1] || `Page ${i+1}`, text: match?.[2] || part, created };
        })
      : [{title: opened.subject || "Shared journal", text: rawBody, created}];
    // Mark as seen only after successful verification and decryption.
    markSharedJournalRead(id, uid);
    showJournalReader(opened.subject || "Shared journal", sharedPages, "");
  } catch (error) {
    console.error("Shared journal could not be opened:", error);
    toast(error.message || "Unable to open shared journal.");
  } finally {
    transition.finish();
  }
}
window.openSharedJournal = openSharedJournal;

async function saveSharedJournal(id) {
  try {
    const uid = window.marveaAuth?.currentUser?.uid;
    const ref = window.marveaDB.collection("sharedJournals").doc(id);
    const doc = await ref.get();
    if (!doc.exists || doc.data()?.recipientUID !== uid) throw new Error("This journal is not addressed to this account.");
    const item = doc.data();
    const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
    if (item.packet?.senderFingerprint !== sender.fingerprint) throw new Error("Sender identity mismatch.");
    const trust = await window.MARVEA_MAIL_TRUST.inspect(sender);
    if (trust.status === "key-changed") throw new Error("Sender identity key changed.");
    if (trust.status === "first-use") {
      const approved = await window.marveaConfirm({title:"Verify journal sender",message:`Shared by @${sender.username}\nFingerprint: ${trust.fingerprint}\n\nVerify this fingerprint separately before saving.`,confirmText:"I VERIFIED IT"});
      if (!approved) throw new Error("Sender was not verified.");
      await window.MARVEA_MAIL_TRUST.trustFirstUse(sender);
    }
    const opened = await window.MARVEA_MAIL_CRYPTO.decryptFromSender(item.packet, sender.publicBundle);
    const bookTitle = await window.marveaPrompt({title:"Save shared journal",message:"Choose a book for this entry.",value:"Shared journals",placeholder:"Book title",maxLength:60,confirmText:"SAVE TO BOOK"});
    if (bookTitle === null) return;
    const cleanTitle = bookTitle.trim();
    if (!cleanTitle) throw new Error("Please enter a book title.");
    data.journalBooks ||= [];
    let book = data.journalBooks.find(x => x.title.toLowerCase() === cleanTitle.toLowerCase());
    if (!book) {
      book = {id:`book_${Date.now()}_${Math.random().toString(16).slice(2,8)}`,title:cleanTitle,created:new Date().toISOString()};
      data.journalBooks.unshift(book);
    }
    const entry = {id:`shared_${Date.now()}_${Math.random().toString(16).slice(2)}`,title:opened.subject || "Shared journal",text:opened.body || "",created:new Date().toISOString(),bookId:book.id,sharedBy:sender.username};
    data.journal.unshift(entry);
    if (!(await saveData())) {
      data.journal = data.journal.filter(x => x.id !== entry.id);
      throw new Error("Could not save this journal to your account.");
    }
    renderJournal(); toast("Saved to your Journal.");
  } catch (error) { console.error("Shared journal save failed:",error); toast(error.message || "Unable to save shared journal."); }
}
window.saveSharedJournal = saveSharedJournal;

async function removeSharedJournal(id) {
  const ok = await window.marveaConfirm({title:"Remove shared journal?",message:"It will disappear from your Shared with Me list. The sender's original journal will remain unchanged.",confirmText:"REMOVE",danger:true});
  if (!ok) return;
  try {
    const uid = window.marveaAuth?.currentUser?.uid;
    const ref = window.marveaDB.collection("sharedJournals").doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.data()?.recipientUID !== uid) throw new Error("You cannot remove this journal.");
    await ref.delete(); await renderSharedJournals(); toast("Removed from Shared Journals.");
  } catch (error) { toast(error.message || "Unable to remove shared journal."); }
}
window.removeSharedJournal = removeSharedJournal;

async function addMailLetterToKeepsakes(letter) {
  const uid = window.marveaAuth?.currentUser?.uid;
  if (!uid || !letter || typeof letter !== "object") {
    toast("Unable to save this letter. Please sign in again.");
    return false;
  }
  const item = {
    id: `mail_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    title: String(letter.subject || "A letter for you"),
    text: String(letter.body || ""),
    created: new Date().toISOString(),
    source: "mail",
    mailDesign: { paper: letter.paper || "classic", peer: letter.peer || "MARVÉA MAIL" }
  };
  data.keepsakes.unshift(item);
  if (window.marveaAuth?.currentUser?.uid !== uid) {
    data.keepsakes = data.keepsakes.filter(x => x.id !== item.id);
    toast("Account changed. The letter was not saved.");
    return false;
  }
  const saved = await saveData();
  if (saved && window.marveaAuth?.currentUser?.uid === uid) {
    renderKeepsakes();
    toast("Your letter has been saved to Keepsakes.");
    return true;
  }
  data.keepsakes = data.keepsakes.filter(x => x.id !== item.id);
  toast("Could not save to Keepsakes. Your letter is still in Mail.");
  return false;
}
window.addMailLetterToKeepsakes = addMailLetterToKeepsakes;

window.saveMailLetterToJournal = async function(letter) {
  const uid = window.marveaAuth?.currentUser?.uid;
  if (!uid || !letter || typeof letter !== "object") {
    toast("Unable to save this letter. Please sign in again.");
    return false;
  }
  const books = Array.isArray(data.journalBooks) ? data.journalBooks : (data.journalBooks = []);
  const originalBookIds = new Set(books.map(book => book.id));
  let bookId = "";
  let createdEntryId = null;
  try {
    if (books.length) {
      const choice = await window.marveaChooseJournalBook();
      if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Save cancelled.");
      if (!choice) return false;
      if (choice === "__new__") {
        const title = await window.marveaPrompt({ title: "New journal book", message: "Create a collection for this letter.", placeholder: "Letters I want to keep", maxLength: 60, confirmText: "CREATE & SAVE" });
        if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Save cancelled.");
        if (title === null || !title.trim()) return false;
        const book = { id: `book_${Date.now()}_${Math.random().toString(16).slice(2,8)}`, title: title.trim(), created: new Date().toISOString() };
        books.unshift(book); bookId = book.id;
      } else {
        if (!books.some(book => book.id === choice)) throw new Error("That journal book is no longer available.");
        bookId = choice;
      }
    } else {
      const title = await window.marveaPrompt({ title: "Create a journal book", message: "A letter needs a home. Name its collection.", placeholder: "Letters I want to keep", maxLength: 60, confirmText: "CREATE & SAVE" });
      if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Save cancelled.");
      if (title === null || !title.trim()) return false;
      const book = { id: `book_${Date.now()}_${Math.random().toString(16).slice(2,8)}`, title: title.trim(), created: new Date().toISOString() };
      books.unshift(book); bookId = book.id;
    }

    const entry = {
      id: `journal_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      title: String(letter.subject || "A letter for you"),
      text: String(letter.body || ""),
      created: new Date().toISOString(),
      bookId,
      source: "mail",
      mailDesign: { paper: letter.paper || "classic", peer: letter.peer || "MARVÉA MAIL" }
    };
    createdEntryId = entry.id;
    data.journal.unshift(entry);
    if (window.marveaAuth?.currentUser?.uid !== uid) throw new Error("Account changed. Save cancelled.");
    const saved = await saveData();
    if (!saved || window.marveaAuth?.currentUser?.uid !== uid) {
      data.journal = data.journal.filter(item => item.id !== entry.id);
      throw new Error("Could not save to Journal. Your letter is still in Mail.");
    }
    renderJournal();
    toast("Letter saved to your Journal.");
    return true;
  } catch (error) {
    if (createdEntryId) data.journal = data.journal.filter(item => item.id !== createdEntryId);
    data.journalBooks = data.journalBooks.filter(book => originalBookIds.has(book.id));
    console.error("Mail letter could not be saved to Journal:", error);
    toast(error.message || "Unable to save this letter to Journal.");
    return false;
  }
};

window.marveaChooseJournalBook = function() {
  return new Promise(resolve => {
    const overlay = document.getElementById("journalBookPickerOverlay");
    const select = document.getElementById("journalBookPickerSelect");
    const yes = document.getElementById("journalBookPickerConfirm");
    const no = document.getElementById("journalBookPickerCancel");
    if (!overlay || !select) { resolve(null); return; }
    select.innerHTML = (data.journalBooks || []).map(b => `<option value="${escapeAttr(b.id)}">${escapeHtml(b.title)}</option>`).join("") + '<option value="__new__">＋ Create a new book</option>';
    overlay.classList.add("open"); overlay.setAttribute("aria-hidden", "false");
    const finish = value => { overlay.classList.remove("open"); overlay.setAttribute("aria-hidden", "true"); yes.removeEventListener("click", ok); no.removeEventListener("click", cancel); resolve(value); };
    const ok = () => finish(select.value); const cancel = () => finish(null);
    yes.addEventListener("click", ok); no.addEventListener("click", cancel);
  });
};
window.addMailLetterToKeepsakes = addMailLetterToKeepsakes;

document.getElementById("shareKeepsakeForm")?.addEventListener("submit", shareKeepsake);

/* =================================
   IMPORTANT DATES
================================= */

function renderDates() {
  const container = document.getElementById("dateList");
  if (!container) return;

  const sorted = [...data.dates].sort((a, b) =>
    new Date(a.date) - new Date(b.date)
  );

  if (!sorted.length) {
    container.innerHTML = emptyState(
      "▦",
      "Save the special days",
      "Add an important date to keep it close."
    );
    return;
  }

  container.innerHTML = sorted.map(item => {
    const date = new Date(item.date + "T12:00:00");

    const month = date.toLocaleString("en-US", {
      month: "short"
    }).toUpperCase();

    const day = date.getDate();

    return `
      <div class="date-card">
        <div class="date-number">
          <span>${month}</span>
          <strong>${day}</strong>
        </div>

        <div class="date-info">
          <h3>${escapeHtml(item.title)}</h3>
          <p>${escapeHtml(item.text || formatDate(item.date))}</p>

          <div class="card-actions" style="padding:10px 0 0;justify-content:flex-start">
            <button onclick="openModal('date','${escapeAttr(item.id)}')">EDIT</button>
            <button class="delete" onclick="deleteEntry('date','${escapeAttr(item.id)}')">DELETE</button>
          </div>
        </div>
      </div>
    `;
  }).join("");
}

/* =================================
   IMAGE VIEWER
================================= */

function openViewer(id) {
  const item = data.photos.find(photo => photo.id === id);

  if (!item) return;

  document.getElementById("viewerImage").src = item.image;
  document.getElementById("imageViewer").classList.add("open");
}

function closeViewer() {
  document.getElementById("imageViewer").classList.remove("open");
  document.getElementById("viewerImage").src = "";
}



/* =================================
   ENCRYPTED BACKUP EXPORT
================================= */


async function exportData() {
  const exportUID = window.marveaAuth?.currentUser?.uid;

  const sessionIsSame = () =>
    !!exportUID &&
    window.marveaAuth?.currentUser?.uid === exportUID;

  const assertExportSession = () => {
    if (!sessionIsSame()) {
      throw new Error("Account changed. Export cancelled.");
    }
  };

  try {
    assertExportSession();

    // Capture account-specific storage keys before any await.
    const keys = {
      bouquet: `${BOUQUET_STORAGE_KEY}_${exportUID}`,
      archive: `${BOUQUET_ARCHIVE_KEY}_${exportUID}`,
      colors: `marvea_bouquet_colors_v1_${exportUID}`
    };

    const accountData = JSON.stringify(data);

    const appBackup = {
      data: JSON.parse(accountData),
      bouquet: localStorage.getItem(keys.bouquet),
      archive: localStorage.getItem(keys.archive),
      colors: localStorage.getItem(keys.colors)
    };

    const backupPassword = await window.marveaPrompt({ title: "Protect your memories", message: "Create a backup password with at least 12 characters.", type: "password", minLength: 12, maxLength: 128, confirmText: "CONTINUE" });

    if (backupPassword === null) return;

    assertExportSession();

    if (backupPassword.length < 12) {
      toast("Password must be at least 12 characters.");
      return;
    }

    const confirmPassword = await window.marveaPrompt({ title: "Confirm backup password", message: "Enter the same password once more.", type: "password", minLength: 12, maxLength: 128, confirmText: "CONFIRM" });

    if (confirmPassword === null) return;

    assertExportSession();

    if (backupPassword !== confirmPassword) {
      toast("Passwords do not match.");
      return;
    }

    const result = await MARVEA_ENCRYPTION.createKey(
      backupPassword
    );

    assertExportSession();

    const payload = await MARVEA_ENCRYPTION.encrypt(
      appBackup,
      result.key
    );

    assertExportSession();

    const backup = {
      app: "MARVEA",
      version: 2,
      salt: result.salt,
      payload
    };

    const blob = new Blob(
      [JSON.stringify(backup, null, 2)],
      { type: "application/json" }
    );

    assertExportSession();

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = "marvea-encrypted-backup.json";
    link.click();

    setTimeout(() => URL.revokeObjectURL(url), 1000);

    toast("Encrypted backup exported.");

  } catch (error) {
    console.error("Backup export failed:", error);

    if (sessionIsSame()) {
      toast("Backup export failed.");
    }
  }
}

/* =================================
   SAFE BACKUP MERGE HELPERS
================================= */
function marveaCreateImportedId(prefix = "imported") {
  const random = window.crypto?.randomUUID
    ? window.crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(16).slice(2)}_${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${random}`;
}

function marveaMergeRecordArray(existing, incoming, options = {}) {
  const left = Array.isArray(existing) ? existing : [];
  const right = Array.isArray(incoming) ? incoming : [];
  const result = left.map(item => ({ ...item }));
  const byId = new Map();
  result.forEach((item, index) => {
    if (item && item.id != null) byId.set(String(item.id), index);
  });

  for (const source of right) {
    if (!source || typeof source !== "object" || Array.isArray(source)) continue;
    const item = { ...source };
    let id = item.id == null ? "" : String(item.id);
    if (!id) {
      const serialized = JSON.stringify(item);
      if (result.some(current => JSON.stringify(current) === serialized)) continue;
      item.id = marveaCreateImportedId(options.prefix || "record");
      id = String(item.id);
    }

    if (!byId.has(id)) {
      byId.set(id, result.length);
      result.push(item);
      continue;
    }

    const existingItem = result[byId.get(id)];
    if (JSON.stringify(existingItem) === JSON.stringify(item)) continue;

    // Same ID but different content: preserve both records by assigning
    // the imported copy a fresh ID rather than overwriting existing data.
    const originalId = id;
    item.id = marveaCreateImportedId(options.prefix || "record");
    if (typeof options.onIdCollision === "function") {
      options.onIdCollision(originalId, item.id, item);
    }
    byId.set(String(item.id), result.length);
    result.push(item);
  }
  return result;
}

function marveaMergeAppData(existing, incoming) {
  const current = isValidData(existing) ? existing : emptyData();
  const restored = isValidData(incoming) ? incoming : emptyData();
  const bookIdMap = new Map();
  const currentBooks = Array.isArray(current.journalBooks) ? current.journalBooks : [];
  const incomingBooks = Array.isArray(restored.journalBooks) ? restored.journalBooks : [];

  const mergedBooks = marveaMergeRecordArray(
    currentBooks,
    incomingBooks,
    {
      prefix: "book",
      onIdCollision: (oldId, newId) => bookIdMap.set(String(oldId), String(newId))
    }
  );

  // Imported books without a conflicting ID keep their original IDs.
  for (const book of incomingBooks) {
    if (!book || book.id == null) continue;
    const id = String(book.id);
    if (!bookIdMap.has(id)) bookIdMap.set(id, id);
  }

  const importedJournal = (Array.isArray(restored.journal) ? restored.journal : []).map(entry => ({
    ...entry,
    ...(entry?.bookId ? { bookId: bookIdMap.get(String(entry.bookId)) || String(entry.bookId) } : {})
  }));

  return {
    photos: marveaMergeRecordArray(current.photos, restored.photos, { prefix: "photo" }),
    journal: marveaMergeRecordArray(current.journal, importedJournal, { prefix: "journal" }),
    keepsakes: marveaMergeRecordArray(current.keepsakes, restored.keepsakes, { prefix: "keepsake" }),
    dates: marveaMergeRecordArray(current.dates, restored.dates, { prefix: "date" }),
    journalBooks: mergedBooks
  };
}

function marveaParseArray(value) {
  if (!value) return [];
  const parsed = JSON.parse(value);
  return Array.isArray(parsed) ? parsed : [];
}

function marveaMergeFlowerArchive(existingValue, incomingValue) {
  const existing = marveaParseArray(existingValue);
  const incoming = marveaParseArray(incomingValue);
  const byMonth = new Map();
  for (const item of [...existing, ...incoming]) {
    if (!item || typeof item.month !== "string") continue;
    const previous = byMonth.get(item.month);
    const days = [...new Set([
      ...(Array.isArray(previous?.claimedDays) ? previous.claimedDays : []),
      ...(Array.isArray(item.claimedDays) ? item.claimedDays : [])
    ].filter(day => Number.isInteger(day) && day >= 1 && day <= 31))].sort((a,b) => a-b);
    byMonth.set(item.month, { month: item.month, claimedDays: days });
  }
  return [...byMonth.values()].sort((a,b) => b.month.localeCompare(a.month));
}

function marveaMergeCurrentBouquet(existingValue, incomingValue, archive) {
  const parse = value => {
    if (!value) return null;
    try {
      const item = JSON.parse(value);
      if (!item || typeof item.month !== "string" || !Array.isArray(item.claimedDays)) return null;
      return item;
    } catch (_) { return null; }
  };
  const existing = parse(existingValue);
  const incoming = parse(incomingValue);
  if (!existing) return incoming ? JSON.stringify(incoming) : null;
  if (!incoming) return JSON.stringify(existing);

  if (existing.month === incoming.month) {
    const claimedDays = [...new Set([...existing.claimedDays, ...incoming.claimedDays])]
      .filter(day => Number.isInteger(day) && day >= 1 && day <= 31).sort((a,b) => a-b);
    return JSON.stringify({
      ...incoming,
      ...existing,
      claimedDays,
      lastClaimDate: existing.lastClaimDate || incoming.lastClaimDate || ""
    });
  }

  // Keep the newer month as the active bouquet and retain the older one in archive.
  const [newer, older] = existing.month > incoming.month
    ? [existing, incoming] : [incoming, existing];
  if (older.claimedDays.length) {
    const merged = marveaMergeFlowerArchive(JSON.stringify(archive), JSON.stringify([
      { month: older.month, claimedDays: older.claimedDays }
    ]));
    archive.splice(0, archive.length, ...merged);
  }
  return JSON.stringify(newer);
}

/* =================================
   ENCRYPTED BACKUP IMPORT
================================= */

async function importData(event) {
  const file = event.target.files?.[0];

  if (!file) return;

  const importUID = window.marveaAuth?.currentUser?.uid;

  const sessionIsSame = () =>
    !!importUID &&
    window.marveaAuth?.currentUser?.uid === importUID;

  const assertImportSession = () => {
    if (!sessionIsSame()) {
      throw new Error("Account changed. Import cancelled.");
    }
  };

  let oldData = null;
  let oldStorage = {};
  let keys = null;
  let backupStarted = false;
  let importStage = "Starting import";
  let diagnosticPhotos = "Not decrypted";
  let diagnosticFlowers = "Not decrypted";

  try {
    importStage = "Reading backup file";
    assertImportSession();

    const text = await file.text();

    assertImportSession();

    importStage = "Checking backup file format";
    const backup = JSON.parse(text);

    if (
      backup.app !== "MARVEA" ||
      backup.version !== 2 ||
      !backup.salt ||
      !backup.payload
    ) {
      throw new Error("Invalid backup.");
    }

    if (!(await window.marveaConfirm({ title: "Merge backup with this device?", message: "Your existing Gallery, Journal, Keepsakes, Dates and Bouquet progress will be kept. Backup entries will be added; matching entries will not be duplicated. If two different entries share an ID, both will be preserved.", confirmText: "MERGE BACKUP", danger: false }))) return;

    assertImportSession();

    const backupPassword = await window.marveaPrompt({ title: "Unlock your backup", message: "Enter the password used when this backup was created.", type: "password", minLength: 12, maxLength: 128, confirmText: "UNLOCK" });

    if (backupPassword === null) return;

    assertImportSession();

    if (backupPassword.length < 12) {
      toast("Invalid backup password.");
      return;
    }

    importStage = "Unlocking backup";
    const importedKey = await MARVEA_ENCRYPTION.openKey(
      backupPassword,
      backup.salt
    );

    assertImportSession();

    importStage = "Decrypting backup contents";
    const imported = await MARVEA_ENCRYPTION.decrypt(
      backup.payload,
      importedKey
    );

    assertImportSession();

    importStage = "Validating restored data";
    if (
      !imported ||
      !isValidData(imported.data) ||
      (typeof imported.bouquet !== "string" && imported.bouquet !== null) ||
      (typeof imported.archive !== "string" && imported.archive !== null) ||
      (typeof imported.colors !== "string" && imported.colors !== null)
    ) {
      throw new Error("Invalid backup contents.");
    }

    diagnosticPhotos = String(imported.data.photos.length);
    try {
      const flowerState = imported.bouquet ? JSON.parse(imported.bouquet) : null;
      diagnosticFlowers = flowerState && Array.isArray(flowerState.claimedDays)
        ? String(flowerState.claimedDays.length)
        : "0 (no current bouquet progress)";
    } catch (_) {
      diagnosticFlowers = "Present but unreadable";
    }

    // Build storage keys using the original captured UID.
    keys = {
      data: `${DATA_STORAGE_KEY}_${importUID}`,
      bouquet: `${BOUQUET_STORAGE_KEY}_${importUID}`,
      archive: `${BOUQUET_ARCHIVE_KEY}_${importUID}`,
      colors: `marvea_bouquet_colors_v1_${importUID}`
    };

    oldData = JSON.stringify(data);

    Object.entries(keys).forEach(([name, key]) => {
      oldStorage[name] = localStorage.getItem(key);
    });

    assertImportSession();

    backupStarted = true;

    importStage = "Merging existing memories with backup";
    const mergedData = marveaMergeAppData(data, imported.data);

    importStage = "Preparing merged photos and memories for this phone";
    const preparedData = await prepareImportedDataForStorage(mergedData);
    assertImportSession();

    importStage = "Saving merged Gallery photos and memories on this phone";
    data = preparedData;

    const success = await saveData();

    assertImportSession();

    if (!success) {
      throw marveaLastSaveError || new Error("Unable to save restored data.");
    }

    importStage = "Merging Claim Flowers progress and bouquet archive";
    const mergedArchive = marveaMergeFlowerArchive(
      oldStorage.archive,
      imported.archive
    );
    const mergedBouquet = marveaMergeCurrentBouquet(
      oldStorage.bouquet,
      imported.bouquet,
      mergedArchive
    );
    const existingColors = (() => {
      try { return JSON.parse(oldStorage.colors || "{}"); } catch (_) { return {}; }
    })();
    const importedColors = (() => {
      try { return JSON.parse(imported.colors || "{}"); } catch (_) { return {}; }
    })();
    const mergedColors = JSON.stringify({
      ...(importedColors && typeof importedColors === "object" && !Array.isArray(importedColors) ? importedColors : {}),
      ...(existingColors && typeof existingColors === "object" && !Array.isArray(existingColors) ? existingColors : {})
    });

    const values = {
      bouquet: mergedBouquet,
      archive: JSON.stringify(mergedArchive),
      colors: mergedColors
    };

    Object.entries(values).forEach(([name, value]) => {
      const key = keys[name];
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    });

    assertImportSession();

    importStage = "Refreshing MARVÉA";
    renderAll();

    if (
      window.MARVEA_SYNC &&
      window.MARVEA_SYNC.isReady()
    ) {
      window.MARVEA_SYNC.markLocalChange();
    }

    toast("Backup merged successfully. Existing memories were kept.");

  } catch (error) {
    console.error("Backup import failed:", error);

    // Restore only the original account's storage.
    if (backupStarted && keys) {
      Object.entries(oldStorage).forEach(([name, value]) => {
        const key = keys[name];
        try {
          if (value === null) localStorage.removeItem(key);
          else localStorage.setItem(key, value);
        } catch (rollbackError) {
          console.error("Import rollback storage warning:", name, rollbackError);
        }
      });
    }

    // Restore in-memory data only if the original account is still active.
    if (backupStarted && sessionIsSame() && oldData !== null) {
      data = JSON.parse(oldData);
      renderAll();
    }

    if (sessionIsSame()) {
      const errorName = error?.name || "UnknownError";
      const errorMessage = String(error?.message || error || "No error details").slice(0, 220);
      const report = [
        "MARVÉA IMPORT DIAGNOSTICS",
        "Stage: " + importStage,
        "Error: " + errorName,
        "Details: " + errorMessage,
        "Gallery photos in backup: " + diagnosticPhotos,
        "Claimed flowers in backup: " + diagnosticFlowers,
        "Your password is not shown or saved."
      ].join("\\n");
      toast("Import failed: " + importStage);
      window.alert(report);
    }

  } finally {
    event.target.value = "";
  }
}

/* =================================
   MARVÉA — RESET APP DATA
================================= */

function resetApp() {
  document.getElementById("resetOverlay").classList.add("open");
}

function closeResetModal() {
  document.getElementById("resetOverlay").classList.remove("open");
}



async function confirmReset() {
  const resetButton = document.querySelector(".reset-confirm");

  if (!resetButton) return;

  resetButton.disabled = true;

  const resetUID = window.marveaAuth?.currentUser?.uid;

  let oldData = null;
  let oldJournalForReset = [];
  let oldPhoto = null;
  let photoDeleteStarted = false;
  let oldStorage = {};
  let storageKeys = [];

  const sessionIsSame = () =>
    window.marveaAuth?.currentUser?.uid === resetUID;

  const assertResetSession = () => {
    if (!sessionIsSame()) {
      throw new Error("Account changed. Reset cancelled.");
    }
  };

  // Restore the original avatar using the captured account UID.
  // This does not depend on whichever account is currently signed in.
  const restoreAvatarForResetUID = async (photo) => {
    if (!photo) return;

    const db = await openProfileDB();

    await new Promise((resolve, reject) => {
      const transaction = db.transaction(
        PROFILE_STORE,
        "readwrite"
      );

      transaction.objectStore(PROFILE_STORE).put(
        photo,
        `avatar_${resetUID}`
      );

      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  };

  try {
    if (!resetUID) {
      throw new Error("No signed-in account.");
    }

    assertResetSession();

    oldData = JSON.stringify(data);
    oldJournalForReset = Array.isArray(data.journal) ? data.journal.slice() : [];

    // Capture all account-specific keys before any await.
    storageKeys = [
      `${DATA_STORAGE_KEY}_${resetUID}`,
      getBouquetStorageKey(),
      getBouquetArchiveKey(),
      `marvea_bouquet_colors_v1_${resetUID}`,
      getAccountProfileKey()
    ];

    assertResetSession();

    storageKeys.forEach(key => {
      oldStorage[key] = localStorage.getItem(key);
    });

    oldPhoto = await loadProfilePhoto();

    assertResetSession();

    const empty = emptyData();

    if (!isValidData(empty)) {
      throw new Error("Invalid reset data.");
    }

    // Clear account journals from IndexedDB as part of the explicit reset.
    await marveaDeleteJournal(resetUID);
    // Save compact empty app data.
    localStorage.setItem(
      `${DATA_STORAGE_KEY}_${resetUID}`,
      JSON.stringify({ ...empty, journal: [] })
    );

    storageKeys.slice(1).forEach(key => {
      localStorage.removeItem(key);
    });

    assertResetSession();

    photoDeleteStarted = true;
    await deleteProfilePhoto();

    assertResetSession();

    data = empty;

    if (window.refreshMarveaProfile) {
      window.refreshMarveaProfile();
    }

    assertResetSession();

    if (window.refreshMarveaProfilePhoto) {
      await window.refreshMarveaProfilePhoto();
    }

    assertResetSession();

    closeResetModal();
    renderAll();

    if (
      window.MARVEA_SYNC &&
      window.MARVEA_SYNC.isReady()
    ) {
      window.MARVEA_SYNC.markLocalChange();
    }

    toast("MARVÉA has been reset.");

  } catch (error) {
    console.error("Reset error:", error);

    // Restore the original journal collection if reset did not complete.
    try { await marveaWriteJournal(resetUID, oldJournalForReset); }
    catch (journalRollbackError) { console.error("Journal reset rollback failed:", journalRollbackError); }

    // Restore only the storage belonging to the original account.
    Object.entries(oldStorage).forEach(([key, value]) => {
      if (value === null) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, value);
      }
    });

    // If avatar deletion may have happened, restore its original copy.
    if (photoDeleteStarted && oldPhoto) {
      try {
        await restoreAvatarForResetUID(oldPhoto);
      } catch (photoError) {
        console.error("Avatar rollback failed:", photoError);
      }
    }

    // Never put the old account's data into another account's memory.
    if (sessionIsSame() && oldData !== null) {
      data = JSON.parse(oldData);

      if (window.refreshMarveaProfile) {
        window.refreshMarveaProfile();
      }

      if (window.refreshMarveaProfilePhoto) {
        try {
          await window.refreshMarveaProfilePhoto();
        } catch (photoError) {
          console.error("Avatar refresh failed:", photoError);
        }
      }

      if (sessionIsSame()) {
        renderAll();
        toast("Reset failed. Your previous data was restored.");
      }
    }

  } finally {
    resetButton.disabled = false;
  }
}


/* =================================
   HELPERS
================================= */

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}

function formatDate(value) {
  if (!value) return "";

  const date = new Date(value);

  if (isNaN(date.getTime())) return "";

  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric"
  });
}

/* =================================
   EMPTY STATE
================================= */

function emptyState(icon, title, message) {
  return `
    <div class="empty-state">
      <div class="empty-icon">${escapeHtml(icon)}</div>
      <h3>${escapeHtml(title)}</h3>
      <p>${escapeHtml(message)}</p>
    </div>
  `;
}

/* =================================
   TOAST MESSAGE
================================= */

function toast(message) {
  const box = document.getElementById("toast");

  if (!box) return;

  box.textContent = message;
  box.classList.add("show");

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    box.classList.remove("show");
  }, 2500);
}



/* =================================
   MARVÉA — MONTHLY GROWING BOUQUET
================================= */


const BOUQUET_STORAGE_KEY = "marvea_bouquet_v2";
const BOUQUET_ARCHIVE_KEY = "marvea_bouquet_archive_v1";


function getAccountBouquetStorageKey(baseKey) {
  const uid = window.marveaAuth?.currentUser?.uid;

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

function getBouquetStorageKey() {
  return getAccountBouquetStorageKey(BOUQUET_STORAGE_KEY);
}

function getBouquetArchiveKey() {
  return getAccountBouquetStorageKey(BOUQUET_ARCHIVE_KEY);
}



function getMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function getDaysInMonth() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
}

function getTodayKey() {
  const now = new Date();

  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
}


function getBouquetData() {
  try {
    const bouquetKey = getBouquetStorageKey();
    const archiveKey = getBouquetArchiveKey();

    const saved = JSON.parse(
      localStorage.getItem(bouquetKey)
    );

    if (saved && saved.month !== getMonthKey()) {
      if (
        Array.isArray(saved.claimedDays) &&
        saved.claimedDays.length > 0
      ) {
        let archive = JSON.parse(
          localStorage.getItem(archiveKey) || "[]"
        );

        if (!Array.isArray(archive)) archive = [];

        const alreadySaved = archive.some(
          item => item.month === saved.month
        );

        if (!alreadySaved) {
          archive.push({
            month: saved.month,
            claimedDays: saved.claimedDays
          });

          archive.sort((a, b) =>
            b.month.localeCompare(a.month)
          );

          localStorage.setItem(
            archiveKey,
            JSON.stringify(archive)
          );

          if (
            window.MARVEA_SYNC &&
            window.MARVEA_SYNC.isReady()
          ) {
            window.MARVEA_SYNC.markLocalChange();
          }
        }
      }
    }

    if (
      saved &&
      saved.month === getMonthKey() &&
      Array.isArray(saved.claimedDays) &&
      saved.claimedDays.every(
        day =>
          Number.isInteger(day) &&
          day >= 1 &&
          day <= getDaysInMonth()
      )
    ) {
      return saved;
    }

  } catch (error) {
    console.error("Bouquet loading failed:", error);
  }

  return {
    month: getMonthKey(),
    claimedDays: [],
    lastClaimDate: ""
  };
}



/* =================================
   BOUQUET ILLUSTRATION — RANDOM PASTELS
   ACCOUNT-SPECIFIC COLORS
================================= */

function createBouquetIllustration(claimedDays, forceComplete = false) {
  const days = [...new Set((Array.isArray(claimedDays) ? claimedDays : [])
    .filter(day => Number.isInteger(day) && day >= 1 && day <= 31))].sort((a, b) => a - b);
  const count = days.length;
  const isComplete = forceComplete || (count === 31 && days.every((day, index) => day === index + 1));

  const colorStorageKey = getAccountBouquetStorageKey("marvea_bouquet_colors_v1");
  let savedColors = {};
  try {
    savedColors = JSON.parse(localStorage.getItem(colorStorageKey) || "{}");
    if (!savedColors || typeof savedColors !== "object" || Array.isArray(savedColors)) savedColors = {};
  } catch (error) { savedColors = {}; }

  const palettes = [
    ["#E9AFC0", "#F7D9E1", "#D58AA4"], // rose pink
    ["#F2D17B", "#F8E9B7", "#D9A84E"], // butter yellow
    ["#E7B7D4", "#F3D7E8", "#BD82A8"], // soft lilac pink
    ["#B9CADF", "#E0EAF4", "#839DBD"], // powder blue
    ["#E9B39B", "#F5D8C9", "#C98268"], // peach
    ["#C1D2AE", "#E4EED9", "#8BA578"], // sage green
    ["#C6B5E2", "#E8DFF5", "#9580BD"], // lavender
    ["#E6B8A8", "#F5DED5", "#C98B78"], // warm blush
    ["#B7D7D0", "#DFF0EB", "#79A99E"]  // seafoam
  ];
  const types = ["daisy", "tulip", "lily", "rose"];
  let flowersChanged = false;
  function flowerMarkup(type, x, y, palette, scale) {
    const [main, light, center] = palette;
    const common = `transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale})"`;
    if (type === "tulip") return `<g ${common}>
      <path d="M0 2 C-16 -5 -15 -21 -7 -28 C-5 -17 0 -17 0 -31 C7 -19 11 -20 12 -28 C20 -14 14 -3 0 2Z" fill="${main}" stroke="${center}" stroke-width="1.2"/>
      <path d="M-7 -23 Q0 -13 0 0 M8 -22 Q3 -12 0 0" fill="none" stroke="${light}" stroke-width="1.4" opacity=".85"/>
    </g>`;
    if (type === "lily") return `<g ${common}>
      ${[0,60,120,180,240,300].map(a => `<path d="M0 1 C-13 -10 -12 -27 0 -34 C12 -27 13 -10 0 1Z" fill="${main}" stroke="${center}" stroke-width=".8" transform="rotate(${a})"/>`).join("")}
      <circle r="4.2" fill="#D7A64F"/><path d="M-2 -2 L-10 -12 M2 -2 L10 -12 M0 -3 L0 -15" stroke="#B9843E" stroke-width="1.2" stroke-linecap="round"/>
    </g>`;
    if (type === "rose") return `<g ${common}>
      <path d="M0 5 C-20 0 -20 -17 -7 -22 C-17 -32 -2 -40 7 -28 C21 -32 23 -13 11 -8 C16 3 5 11 0 5Z" fill="${main}" stroke="${center}" stroke-width="1"/>
      <path d="M-7 -22 C2 -28 13 -19 5 -12 C-3 -6 -10 -14 -3 -19 C4 -24 10 -16 4 -11" fill="none" stroke="${light}" stroke-width="2" stroke-linecap="round"/>
    </g>`;
    return `<g ${common}>
      ${[0,45,90,135,180,225,270,315].map(a => `<ellipse cx="0" cy="-12" rx="5.5" ry="12" fill="${main}" stroke="${center}" stroke-width=".65" transform="rotate(${a})"/>`).join("")}
      <circle r="5" fill="#D9AD55"/><circle r="2" fill="#F8E7B5"/>
    </g>`;
  }

  let stems = "";
  let blooms = "";
  days.forEach((day, index) => {
    // Choose a flower variety and color palette once per claimed day.
    // Persist the choice so refreshes and sync renders never reroll old flowers.
    let savedFlower = savedColors[day];
    if (!savedFlower || typeof savedFlower !== "object" ||
        !Number.isInteger(savedFlower.typeIndex) ||
        !Number.isInteger(savedFlower.paletteIndex)) {
      savedFlower = {
        typeIndex: Math.floor(Math.random() * types.length),
        paletteIndex: Math.floor(Math.random() * palettes.length)
      };
      savedColors[day] = savedFlower;
      flowersChanged = true;
    }
    const type = types[savedFlower.typeIndex % types.length];
    const palette = palettes[savedFlower.paletteIndex % palettes.length];
    let x, y, baseX;

    if (isComplete) {
      const ring = index % 3;
      const angle = (Math.floor(index / 3) / Math.ceil(count / 3)) * Math.PI * 2 - Math.PI / 2 + ring * 0.22;
      const radiusX = 22 + ring * 25;
      const radiusY = 13 + ring * 13;
      x = 150 + Math.cos(angle) * radiusX;
      y = 112 + Math.sin(angle) * radiusY;
      baseX = 150 + Math.cos(angle) * 8;
    } else {
      // Compact, gently staggered growth: shorter stems and clear space between blooms.
      const col = index % 5;
      const row = Math.floor(index / 5);
      x = 78 + col * 36 + (row % 2) * 5;
      y = 132 + row * 19 + (col % 2) * 4;
      baseX = 150 + (x - 150) * 0.22;
    }

    // Keep the original two-leaf placement: both leaves share the same point
    // on the curved stem, matching the user's older illustration.
    const controlX = (baseX + x) / 2;
    const controlY = 188;
    function stemPoint(t) {
      const oneMinusT = 1 - t;
      return {
        x: oneMinusT * oneMinusT * baseX + 2 * oneMinusT * t * controlX + t * t * x,
        y: oneMinusT * oneMinusT * 255 + 2 * oneMinusT * t * controlY + t * t * (y + 2)
      };
    }
    const leaf = stemPoint(0.55);

    stems += `<g>
      <path d="M${baseX.toFixed(1)} 255 Q${controlX.toFixed(1)} ${controlY} ${x.toFixed(1)} ${(y + 2).toFixed(1)}" fill="none" stroke="#829B79" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M${leaf.x} ${leaf.y} Q${leaf.x - 8} ${leaf.y - 7} ${leaf.x - 21} ${leaf.y - 3} Q${leaf.x - 14} ${leaf.y} ${leaf.x} ${leaf.y}" fill="#9DB58D" stroke="#829B79" stroke-width=".8"/>
      <path d="M${leaf.x} ${leaf.y} Q${leaf.x + 9} ${leaf.y - 27} ${leaf.x + 22} ${leaf.y - 25} Q${leaf.x + 16} ${leaf.y - 14} ${leaf.x} ${leaf.y}" fill="#829B79" stroke="#6F8B69" stroke-width=".8"/>
    </g>`;
    blooms += flowerMarkup(type, x, y, palette, isComplete ? 0.82 : 0.72);
  });

  if (flowersChanged) {
    try { localStorage.setItem(colorStorageKey, JSON.stringify(savedColors)); }
    catch (error) { console.warn("Bouquet flower choices could not be saved.", error); }
  }

  const pot = `<path d="M105 245 Q150 254 195 245 L184 319 Q150 335 116 319Z" fill="#C99A78" stroke="#A8795A" stroke-width="2"/>
    <path d="M105 245 Q150 258 195 245 L195 258 Q150 272 105 258Z" fill="#E5C1A1" stroke="#A8795A" stroke-width="1.5"/>
    <path d="M119 273 Q150 282 181 273" fill="none" stroke="#F2DDC8" stroke-width="2" opacity=".8"/>`;

  return `<svg viewBox="0 0 300 350" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${isComplete ? "Completed mixed flower bouquet" : "Flowers growing separately in a pot"}">
    <ellipse cx="150" cy="329" rx="63" ry="8" fill="#6F5948" opacity=".12"/>
    ${stems}${blooms}<g>${pot}</g>
  </svg>`;
}

/* =================================
   RENDER BOUQUET
================================= */

function renderBouquet() {
  const bouquet = getBouquetData();
  const count = bouquet.claimedDays.length;
  const total = getDaysInMonth();

  const preview = document.getElementById("bouquetPreview");
  const progress = document.getElementById("bouquetProgress");
  const button = document.getElementById("claimFlowerBtn");

  if (!preview || !progress || !button) return;

  preview.innerHTML = createBouquetIllustration(
    bouquet.claimedDays
  );
  renderFlyingButterflies(preview);

  progress.textContent = count === total
    ? "Your bouquet is complete."
    : `${count} of ${total} flowers collected`;

  const claimedToday =
    bouquet.claimedDays.includes(new Date().getDate());

  if (count === total) {
    button.textContent = "BOUQUET COMPLETE";
    button.disabled = true;
  } else if (claimedToday) {
    button.textContent = "COME BACK TOMORROW";
    button.disabled = true;
  } else {
    button.textContent = "CLAIM TODAY'S FLOWER";
    button.disabled = false;
  }

}



/* =================================
   MARVÉA — MY BOUQUETS SHELF
   ACCOUNT-SPECIFIC ARCHIVE
================================= */

function renderBouquetArchive() {
  const container = document.getElementById("bouquetArchive");
  if (!container) return;

  let archive = [];

  try {
    archive = JSON.parse(
      localStorage.getItem(getBouquetArchiveKey()) || "[]"
    );

    if (!Array.isArray(archive)) archive = [];
  } catch (error) {
    console.error("Archive loading failed:", error);
  }

  if (archive.length === 0) {
    container.innerHTML = `
      <div class="empty-shelf">
        <div class="shelf-empty-message">
          <span>✿</span>
          <p>Your shelf is waiting for blooms.</p>
        </div>
        <div class="shelf-board"></div>
        <div class="shelf-shadow"></div>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div class="bouquet-shelf">
      ${archive.map(item => {
        const [year, month] = item.month.split("-");

        const monthName = new Date(
          Number(year),
          Number(month) - 1
        ).toLocaleDateString("en-US", {
          month: "long",
          year: "numeric"
        });

        return `
          <div class="shelf-bouquet">
            <div class="shelf-bouquet-art">
              ${createBouquetIllustration(item.claimedDays, true)}
            </div>
            <p class="shelf-month">${monthName}</p>
          </div>
        `;
      }).join("")}
      <div class="shelf-board"></div>
      <div class="shelf-shadow"></div>
    </div>
  `;
}



/* =================================
   LIFETIME BUTTERFLY MILESTONES
   5 flowers = 1, 15 = 2, 30 = 3
================================= */

function getLifetimeClaimedFlowerCount() {
  const months = new Map();
  try {
    const archive = JSON.parse(localStorage.getItem(getBouquetArchiveKey()) || "[]");
    if (Array.isArray(archive)) {
      archive.forEach(item => {
        if (!item || typeof item.month !== "string" || !Array.isArray(item.claimedDays)) return;
        const days = [...new Set(item.claimedDays.filter(day => Number.isInteger(day) && day >= 1 && day <= 31))];
        months.set(item.month, days.length);
      });
    }
    const current = getBouquetData();
    if (current && typeof current.month === "string" && Array.isArray(current.claimedDays)) {
      const days = [...new Set(current.claimedDays.filter(day => Number.isInteger(day) && day >= 1 && day <= 31))];
      months.set(current.month, days.length);
    }
  } catch (error) {
    console.error("Lifetime flower count could not be calculated:", error);
  }
  return [...months.values()].reduce((sum, count) => sum + count, 0);
}

/* =================================
   MARVÉA — FREE-FLYING BUTTERFLIES
   Butterflies orbit and drift around the live bouquet.
================================= */
function renderFlyingButterflies(preview) {
  // Butterflies belong to the Home screen only. renderAll() also refreshes
  // the bouquet while other tabs are open, so check the active navigation
  // state before creating the viewport-wide overlay.
  const activeNav = document.querySelector('.nav-btn.active');
  const activePage = document.querySelector('.page.active');
  const activePageName = String(activeNav?.dataset.page || activePage?.id || '').toLowerCase();
  const homeIsActive = activePageName === 'home' || activePageName === 'homepage';

  // Always clear the overlay first so it cannot remain visible on other tabs.
  document.querySelectorAll('.butterfly-flight-layer').forEach(node => node.remove());
  if (!preview || !homeIsActive) return;

  const total = getLifetimeClaimedFlowerCount();
  const unlocked = total >= 30 ? 3 : total >= 15 ? 2 : total >= 5 ? 1 : 0;
  if (!unlocked) return;

  const colors = ['fairy-blue', 'fairy-lilac', 'fairy-rose'];
  const butterflies = colors.slice(0, unlocked).map(color => {
    // Pick one of the five distinct wing-flap GIFs independently per butterfly.
    const gifNumber = Math.floor(Math.random() * 5) + 1;
    return `
    <span class="flying-butterfly ${color}" role="img" aria-label="Fairytale butterfly">
      <img src="./assets/butterflies/butterfly-${gifNumber}.gif" alt="" draggable="false">
    </span>`;
  }).join('');

  const layer = document.createElement('div');
  layer.className = 'butterfly-flight-layer';
  layer.setAttribute('aria-label', 'Your unlocked fairytale butterflies flying across the screen');
  layer.innerHTML = butterflies;
  // Attach to body so the fixed layer covers the viewport, including the bottom navigation.
  // The layer is clipped at the viewport edge and never expands the scrollable document.
  document.body.appendChild(layer);

  // Every butterfly gets its own continuously changing, randomized flight.
  // Position changes only on X/Y; the artwork is mirrored horizontally to face travel.
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) return;

  const butterfliesInLayer = [...layer.querySelectorAll('.flying-butterfly')];
  const random = (min, max) => min + Math.random() * (max - min);
  const getBounds = butterfly => ({
    maxX: Math.max(0, Math.min(layer.clientWidth, window.innerWidth) - butterfly.offsetWidth),
    maxY: Math.max(0, Math.min(layer.clientHeight, window.innerHeight) - butterfly.offsetHeight)
  });

  butterfliesInLayer.forEach((butterfly, index) => {
    const bounds = getBounds(butterfly);
    let x = random(0, bounds.maxX);
    let y = random(0, bounds.maxY);
    let fromX = x, fromY = y;
    let toX = random(0, bounds.maxX), toY = random(0, bounds.maxY);
    let startedAt = 0;
    let duration = random(2600, 5200) + index * 370;
    let lastX = x;

    butterfly.style.left = `${x}px`;
    butterfly.style.top = `${y}px`;
    butterfly.style.animation = 'none';

    const fly = now => {
      if (!layer.isConnected) return;
      if (!startedAt) startedAt = now + index * 240;
      if (now < startedAt) {
        requestAnimationFrame(fly);
        return;
      }

      // Re-read viewport bounds while flying so rotation/resizing cannot send a
      // butterfly below the visible screen or into the document's scroll area.
      const liveBounds = getBounds(butterfly);
      fromX = Math.min(fromX, liveBounds.maxX);
      fromY = Math.min(fromY, liveBounds.maxY);
      toX = Math.min(toX, liveBounds.maxX);
      toY = Math.min(toY, liveBounds.maxY);
      let progress = Math.min(1, (now - startedAt) / duration);
      // Smooth, gentle movement between independently selected destinations.
      const eased = progress * progress * (3 - 2 * progress);
      x = fromX + (toX - fromX) * eased;
      y = fromY + (toY - fromY) * eased;
      butterfly.style.left = `${x}px`;
      butterfly.style.top = `${y}px`;

      const deltaX = x - lastX;
      if (Math.abs(deltaX) > 0.025) {
        butterfly.classList.toggle('facing-left', deltaX < 0);
      }
      lastX = x;

      if (progress >= 1) {
        fromX = x;
        fromY = y;
        const currentBounds = getBounds(butterfly);
        // Avoid tiny repeated loops: choose a meaningfully different destination.
        let nextX = fromX, nextY = fromY;
        for (let attempt = 0; attempt < 8; attempt++) {
          nextX = random(0, currentBounds.maxX);
          nextY = random(0, currentBounds.maxY);
          if (Math.hypot(nextX - fromX, nextY - fromY) > 85) break;
        }
        toX = nextX;
        toY = nextY;
        startedAt = now;
        duration = random(2600, 5200) + random(0, 650);
      }
      requestAnimationFrame(fly);
    };
    requestAnimationFrame(fly);
  });
}

/* =================================
   CLAIM DAILY FLOWER
   ACCOUNT-SPECIFIC STORAGE
================================= */

function claimDailyFlower() {
  const bouquet = getBouquetData();
  const today = new Date();
  const todayKey = getTodayKey();
  const dayOfMonth = today.getDate();

  if (bouquet.claimedDays.includes(dayOfMonth)) {
    toast("You already claimed today's flower.");
    return;
  }

  bouquet.claimedDays.push(dayOfMonth);
  bouquet.claimedDays.sort((a, b) => a - b);
  bouquet.lastClaimDate = todayKey;

  try {
    localStorage.setItem(
      getBouquetStorageKey(),
      JSON.stringify(bouquet)
    );

    if (
      window.MARVEA_SYNC &&
      window.MARVEA_SYNC.isReady()
    ) {
      window.MARVEA_SYNC.markLocalChange();
    }

    renderBouquet();
    renderBouquetArchive();
      showPetalAnimation();

    toast(
      bouquet.claimedDays.length === getDaysInMonth()
        ? "Your monthly bouquet is complete!"
        : "A new flower has joined your bouquet."
    );

  } catch (error) {
    console.error("Bouquet save failed:", error);
    toast("Unable to save your flower.");
  }
}

/* =================================
   FALLING PETALS ANIMATION
================================= */

function showPetalAnimation() {
  const container = document.createElement("div");
  container.className = "petal-animation";

  const colors = [
    "#e8b8c5",
    "#f3d5d9",
    "#d9c4a5",
    "#fff0e8",
    "#c9a96e"
  ];

  for (let i = 0; i < 22; i++) {
    const petal = document.createElement("span");

    petal.className = "falling-petal";
    petal.style.left = Math.random() * 100 + "%";
    petal.style.background =
      colors[Math.floor(Math.random() * colors.length)];
    petal.style.animationDelay = Math.random() * 1.5 + "s";
    petal.style.animationDuration = 2.5 + Math.random() * 1.5 + "s";

    container.appendChild(petal);
  }

  document.body.appendChild(container);

  setTimeout(() => {
    container.remove();
  }, 5000);
}
