/* =========================================
   MARVÉA MAIL — SECURE DELIVERY
   Step 4: encrypted Firestore send/receive.
   Letter contents are encrypted before upload.
========================================= */
(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const state = { folder: "inbox", drafts: [], letters: [], busy: false, openedLetter: null };
  const LETTERS = "mailLetters";

  function activeUID() {
    const uid = window.marveaAuth?.currentUser?.uid;
    if (!uid || !window.marveaAccountReady || !window.marveaUsernameReady || window.marveaVerifiedUID !== uid) {
      throw new Error("Sign in to your verified MARVÉA account first.");
    }
    if (!window.marveaDB) throw new Error("MARVÉA database is unavailable.");
    return uid;
  }

  function accountKey() {
    return `marvea_mail_drafts_v1_${activeUID()}`;
  }

  function readStateKey(uid = activeUID()) {
    return `marvea_mail_read_v1_${uid}`;
  }

  function getLocalReadMap(uid = activeUID()) {
    try {
      const value = JSON.parse(localStorage.getItem(readStateKey(uid)) || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch (_) {
      return {};
    }
  }

  function rememberLocallyRead(letterID, uid = activeUID()) {
    const map = getLocalReadMap(uid);
    map[letterID] = new Date().toISOString();
    localStorage.setItem(readStateKey(uid), JSON.stringify(map));
  }

  function isLocallyRead(letterID, uid = activeUID()) {
    return !!getLocalReadMap(uid)[letterID];
  }

  function assertSameAccount(uid) {
    if (activeUID() !== uid) throw new Error("Account changed. Mail operation cancelled.");
  }

  function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out. Check your connection and try again.`)), ms);
      })
    ]).finally(() => clearTimeout(timer));
  }

  function setSendStage(button, label) {
    if (button) button.textContent = label;
  }

  function loadDrafts() {
    try {
      state.drafts = JSON.parse(localStorage.getItem(accountKey()) || "[]");
      if (!Array.isArray(state.drafts)) state.drafts = [];
    } catch (error) {
      console.error("Mail drafts could not be loaded.", error);
      state.drafts = [];
    }
  }

  function saveDrafts() {
    localStorage.setItem(accountKey(), JSON.stringify(state.drafts));
  }

  async function prepareSecureMail() {
    const uid = activeUID();
    const cryptoAPI = window.MARVEA_MAIL_CRYPTO;
    const keysAPI = window.MARVEA_MAIL_KEYS;
    if (!cryptoAPI || !keysAPI) throw new Error("Secure Mail modules are not loaded.");

    const published = await keysAPI.getMyStatus();
    assertSameAccount(uid);
    const hasKeys = await cryptoAPI.hasDeviceKeys();
    assertSameAccount(uid);

    if (published.published && !hasKeys) {
      throw new Error("This account already has a Mail identity, but this device has no matching private keys. Do not create replacement keys; recovery is not available yet.");
    }
    if (!hasKeys) {
      await cryptoAPI.createDeviceKeys();
      assertSameAccount(uid);
    }
    const result = await keysAPI.publishMyKey();
    assertSameAccount(uid);
    return result;
  }

  let inboxUnsubscribe = null;
  let realtimeUID = null;
  let inboxPrimed = false;
  let seenInboxIDs = new Set();
  let arrivalTimer = null;
  let pendingArrivalLetterId = null;

  function updateMailboxCount(snapshot, uid) {
    const count = snapshot.docs.reduce((total, doc) => {
      const data = doc.data() || {};
      return total + ((!data.readAt && !isLocallyRead(doc.id, uid)) ? 1 : 0);
    }, 0);
    const badge = $("mailboxCount");
    if (!badge) return;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count < 1;
  }

  function dismissArrival(openInbox = false) {
    if (arrivalTimer) clearTimeout(arrivalTimer);
    arrivalTimer = null;
    const overlay = $("mailArrivalOverlay");
    if (overlay) {
      overlay.classList.remove("show", "opening", "revealing", "fly-to-mail");
      delete overlay.dataset.opening;
      overlay.setAttribute("aria-hidden", "true");
    }
    $("mailboxFab")?.classList.remove("mail-arrival-pulse");
    if (openInbox) {
      const letterID = pendingArrivalLetterId;
      pendingArrivalLetterId = null;
      open();
      window.setTimeout(async () => {
        await selectFolder("inbox");
        if (letterID) {
          const current = state.letters.find(item => item.id === letterID);
          if (current) await openLetter(letterID, "inbox");
        }
      }, 220);
    } else {
      // The unread letter remains in Inbox when the notification is dismissed.
      pendingArrivalLetterId = null;
    }
  }

  async function openArrivalLetter() {
    const overlay = $("mailArrivalOverlay");
    if (!overlay || !overlay.classList.contains("show") || !pendingArrivalLetterId || overlay.dataset.opening === "true") return;
    if (arrivalTimer) clearTimeout(arrivalTimer);
    const letterID = pendingArrivalLetterId;
    overlay.dataset.opening = "true";
    const envelope = $("mailArrivalEnvelope");
    const openButton = $("mailArrivalOpen");
    const laterButton = $("mailArrivalLater");
    if (envelope) envelope.disabled = true;
    if (openButton) openButton.disabled = true;
    if (laterButton) laterButton.disabled = true;
    arrivalTimer = null;

    try {
      const opened = await openIncomingLetterDirect(letterID);
      if (!opened) throw new Error("The letter could not be opened. Please try again.");
      // Run the short envelope exit only after the reader is ready, so it never
      // finishes early and leaves the notification visibly waiting on the load.
      overlay.classList.add("opening");
      window.setTimeout(() => {
        overlay.classList.add("revealing");
        window.setTimeout(() => dismissArrival(false), 100);
      }, 170);
    } catch (error) {
      // Never leave the arrival card in its hidden-controls animation state.
      overlay.classList.remove("opening", "revealing");
      delete overlay.dataset.opening;
      if (envelope) envelope.disabled = false;
      if (openButton) openButton.disabled = false;
      if (laterButton) laterButton.disabled = false;
      window.toast?.(error.message || "Unable to open this letter. Please try again.");
    }
  }

  async function openIncomingLetterDirect(letterID) {
    try {
      const uid = activeUID();
      const snap = await withTimeout(
        window.marveaDB.collection(LETTERS).doc(letterID).get(),
        15000,
        "Loading letter"
      );
      assertSameAccount(uid);
      if (!snap.exists || snap.data()?.recipientUID !== uid || snap.data()?.recipientDeletedAt) {
        throw new Error("This letter is no longer available in your mailbox.");
      }
      const item = { id: snap.id, ...snap.data() };
      const existing = state.letters.findIndex(x => x.id === item.id);
      if (existing >= 0) state.letters[existing] = item; else state.letters.unshift(item);
      const overlay = $("mailDirectOverlay");
      overlay?.classList.add("open"); overlay?.setAttribute("aria-hidden", "false");
      await withTimeout(openLetter(letterID, "inbox", true), 20000, "Opening letter");
      assertSameAccount(uid);
      return !!(state.openedLetter && state.openedLetter.id === letterID && state.openedLetter.direct);
    } catch (error) {
      $("mailDirectOverlay")?.classList.remove("open");
      $("mailDirectOverlay")?.setAttribute("aria-hidden", "true");
      window.toast?.(error.message || "Unable to open this letter.");
      return false;
    }
  }

  function closeDirectLetter() {
    $("mailDirectOverlay")?.classList.remove("open");
    $("mailDirectOverlay")?.setAttribute("aria-hidden", "true");
    if (state.openedLetter?.direct) state.openedLetter = null;
  }

  function showArrival(letterData, letterID) {
    const overlay = $("mailArrivalOverlay");
    const sender = $("mailArrivalSender");
    if (!overlay || document.visibilityState !== "visible") return;
    if (sender) sender.textContent = `FROM · @${String(letterData.senderUsername || "someone").replace(/[^a-z0-9_]/gi, "").slice(0, 20) || "someone"}`;
    pendingArrivalLetterId = letterID || null;
    overlay.classList.remove("opening", "revealing", "fly-to-mail");
    delete overlay.dataset.opening;
    overlay.classList.add("show");
    overlay.setAttribute("aria-hidden", "false");
    const envelope = $("mailArrivalEnvelope");
    if (envelope) envelope.disabled = false;
    $("mailArrivalOpen") && ($("mailArrivalOpen").disabled = false);
    $("mailArrivalLater") && ($("mailArrivalLater").disabled = false);
    $("mailArrivalClose") && ($("mailArrivalClose").disabled = false);
    if (arrivalTimer) clearTimeout(arrivalTimer);
    arrivalTimer = null;
  }

  function stopRealtime() {
    if (typeof inboxUnsubscribe === "function") inboxUnsubscribe();
    inboxUnsubscribe = null;
    realtimeUID = null;
    inboxPrimed = false;
    seenInboxIDs = new Set();
  }

  function startRealtime() {
    const pinScreen = $("pinScreen");
    if (
      document.visibilityState !== "visible" ||
      (pinScreen && window.getComputedStyle(pinScreen).display !== "none")
    ) {
      stopRealtime();
      return;
    }

    let uid;
    try { uid = activeUID(); }
    catch (_) { return; }

    if (inboxUnsubscribe && realtimeUID === uid) return;
    if (realtimeUID && realtimeUID !== uid) {
      stopRealtime();
      seenInboxIDs = new Set();
    }

    const query = window.marveaDB.collection(LETTERS).where("recipientUID", "==", uid);
    realtimeUID = uid;
    inboxUnsubscribe = query.onSnapshot(snapshot => {
      if (realtimeUID !== uid || document.visibilityState !== "visible") return;
      assertSameAccount(uid);
      updateMailboxCount(snapshot, uid);

      if (!inboxPrimed) {
        const now = Date.now();
        snapshot.docs.forEach(doc => {
          seenInboxIDs.add(doc.id);
          const incoming = doc.data() || {};
          const created = incoming.createdAt?.toMillis?.() || (incoming.createdAt ? new Date(incoming.createdAt).getTime() : 0);
          // If the receiver opens MARVÉA just after delivery, still surface the new letter.
          if (created && now - created >= 0 && now - created < 120000 && !incoming.readAt && incoming.senderUID !== uid && incoming.format === 1 && incoming.packet?.envelope) {
            showArrival(incoming, doc.id);
          }
        });
        inboxPrimed = true;
        return;
      }

      snapshot.docChanges().forEach(change => {
        if (change.type !== "added") return;
        const doc = change.doc;
        if (seenInboxIDs.has(doc.id)) return;
        seenInboxIDs.add(doc.id);
        const incoming = doc.data() || {};
        if (incoming.format === 1 && incoming.senderUID !== uid && incoming.packet?.envelope) {
          showArrival(incoming, doc.id);
        }
      });

      // Keep the ID cache bounded for long-running sessions.
      if (seenInboxIDs.size > 1500) {
        seenInboxIDs = new Set(snapshot.docs.map(doc => doc.id));
      }
    }, error => {
      console.error("MARVÉA Mail live inbox listener failed.", error);
      stopRealtime();
    });
  }

  // Mail arrival animations are foreground-only. Reconnect when the app
  // becomes visible; no background push notification is registered here.
  const realtimeWatch = window.setInterval(startRealtime, 1200);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") startRealtime();
    else stopRealtime();
  });
  window.addEventListener("pagehide", stopRealtime);

  function open() {
    startRealtime();
    try { loadDrafts(); }
    catch (error) { window.toast?.(error.message); return; }
    $("mailboxOverlay")?.classList.add("open");
    $("mailboxOverlay")?.setAttribute("aria-hidden", "false");
    $("mailboxFab")?.setAttribute("aria-expanded", "true");
    void (async () => {
      try {
        await prepareSecureMail();
        if (state.folder === "inbox" || state.folder === "sent") {
          await loadFolder(state.folder);
        } else if (state.folder === "drafts") {
          renderDrafts();
        } else {
          showMessage("Outbox is empty", "No letters are waiting here.");
        }
        window.toast?.("Secure Mail is ready on this device.");
      } catch (error) {
        console.error("Mail preparation failed.", error);
        showMessage("Secure Mail is not ready", error.message);
        window.toast?.(error.message);
      }
    })();
  }

  function close() {
    state.openedLetter = null;
    $("mailboxOverlay")?.classList.remove("open");
    $("mailboxOverlay")?.setAttribute("aria-hidden", "true");
    $("mailboxFab")?.setAttribute("aria-expanded", "false");
    state.letters = [];
  }

  async function selectFolder(folder) {
    state.folder = folder;
    document.querySelectorAll(".mail-tab").forEach(tab =>
      tab.classList.toggle("active", tab.dataset.folder === folder)
    );
    if (folder === "drafts") { renderDrafts(); return; }
    if (folder === "inbox" || folder === "sent") {
      try { await loadFolder(folder); }
      catch (error) { console.error(error); showMessage("Mailbox unavailable", error.message); }
      return;
    }
    showMessage("Outbox is empty", "No letters are waiting here.");
  }

  function showMessage(title, message) {
    const content = $("mailContent");
    if (!content) return;
    content.innerHTML = `<div class="mail-empty"><span class="mail-empty-icon">✉</span><h3>${escapeHTML(title)}</h3><p>${escapeHTML(message)}</p></div>`;
  }

  function timestampValue(value) {
    if (value?.toMillis) return value.toMillis();
    if (value?.toDate) return value.toDate().getTime();
    const parsed = Date.parse(value || "");
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function formatDate(value) {
    const time = timestampValue(value);
    return time ? new Date(time).toLocaleString() : "Just now";
  }

  async function loadFolder(folder) {
    const uid = activeUID();
    showMessage("Loading letters…", "Checking your secure mailbox.");
    const field = folder === "inbox" ? "recipientUID" : "senderUID";
    const snapshot = await window.marveaDB.collection(LETTERS).where(field, "==", uid).get();
    assertSameAccount(uid);
    const localReads = folder === "inbox" ? getLocalReadMap(uid) : {};
    state.letters = snapshot.docs.map(doc => {
      const item = { id: doc.id, ...doc.data() };
      if (folder === "inbox" && !item.readAt && localReads[item.id]) {
        item.readAt = localReads[item.id];
        item.readLocally = true;
      }
      return item;
    })
      .filter(item => item.format === 1 && item.packet?.envelope &&
        !(folder === "inbox" ? item.recipientDeletedAt : item.senderDeletedAt))
      .sort((a, b) => timestampValue(b.createdAt) - timestampValue(a.createdAt));
    renderLetters(folder);
  }

  function renderLetters(folder) {
    const content = $("mailContent");
    if (!content) return;
    if (!state.letters.length) {
      showMessage(folder === "inbox" ? "Inbox is empty" : "No sent letters", "New letters will appear here.");
      return;
    }
    content.innerHTML = state.letters.map(item => {
      const peer = folder === "inbox" ? item.senderUsername : item.recipientUsername;
      const label = folder === "inbox" ? "FROM" : "TO";
      const unread = folder === "inbox" && !item.readAt;
      const status = folder === "inbox"
        ? (unread ? '<span class="mail-unread-mark">UNREAD</span>' : '<span class="mail-read-mark">READ</span>')
        : '<span class="mail-read-mark">SENT</span>';
      const title = folder === "inbox" ? "Loading letter…" : (item.senderCopy ? "Loading sent copy…" : "Sent copy unavailable");
      const detail = folder === "inbox"
        ? (unread ? "A new private letter." : "This letter has been read.")
        : (item.senderCopy ? "Your private sent copy." : "This older letter has no sender-side encrypted copy.");
      return `<article class="mail-draft-card mail-letter-card" data-letter-card="${escapeHTML(item.id)}"><button type="button" class="mail-letter-open" data-open-letter="${escapeHTML(item.id)}" aria-label="Open letter"><div class="mail-draft-meta">${status} · ${label} @${escapeHTML(peer || "unknown")} · ${escapeHTML(formatDate(item.createdAt))}</div><strong data-letter-subject>${escapeHTML(title)}</strong><p class="mail-preview-text" data-letter-preview>${escapeHTML(detail)}</p></button><button type="button" class="mail-list-delete" data-delete-letter="${escapeHTML(item.id)}" aria-label="Delete letter">DELETE</button></article>`;
    }).join("");
    content.querySelectorAll("[data-open-letter]").forEach(button => {
      button.addEventListener("click", () => void openLetter(button.dataset.openLetter, folder));
    });
    content.querySelectorAll("[data-delete-letter]").forEach(button => {
      button.addEventListener("click", () => void deleteLetterFromList(button.dataset.deleteLetter, folder, button));
    });
    if (folder === "sent") void loadSentPreviews();
    else void loadInboxPreviews();
  }

  async function loadInboxPreviews() {
    const uid = activeUID();
    for (const item of state.letters) {
      assertSameAccount(uid);
      try {
        const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
        assertSameAccount(uid);
        if (item.packet.senderFingerprint !== sender.fingerprint) throw new Error("Sender identity mismatch.");
        await verifyTrust(sender, "Sender");
        assertSameAccount(uid);
        const letter = await window.MARVEA_MAIL_CRYPTO.decryptFromSender(item.packet, sender.publicBundle);
        const card = document.querySelector(`[data-letter-card="${CSS.escape(item.id)}"]`);
        if (!card || state.folder !== "inbox") continue;
        const subject = card.querySelector("[data-letter-subject]");
        const preview = card.querySelector("[data-letter-preview]");
        if (subject) subject.textContent = letter.subject || "A letter for you";
        if (preview) preview.textContent = String(letter.body || "").replace(/\\s+/g, " ").slice(0, 115);
      } catch (error) {
        console.warn("Inbox preview could not be decrypted.", error);
        const card = document.querySelector(`[data-letter-card="${CSS.escape(item.id)}"]`);
        if (card) {
          const subject = card.querySelector("[data-letter-subject]");
          const preview = card.querySelector("[data-letter-preview]");
          if (subject) subject.textContent = "Letter unavailable";
          if (preview) preview.textContent = "Unable to verify or decrypt this letter on this device.";
        }
      }
    }
  }

  async function loadSentPreviews() {
    const uid = activeUID();
    try {
      const me = await window.MARVEA_MAIL_CRYPTO.getPublicIdentity();
      const ownBundle = { ...me.publicBundle, uid };
      for (const item of state.letters) {
        if (!item.senderCopy) continue;
        assertSameAccount(uid);
        try {
          const letter = await window.MARVEA_MAIL_CRYPTO.decryptFromSender(item.senderCopy, ownBundle);
          const card = document.querySelector(`[data-letter-card="${CSS.escape(item.id)}"]`);
          if (!card || state.folder !== "sent") continue;
          const subject = card.querySelector("[data-letter-subject]");
          const preview = card.querySelector("[data-letter-preview]");
          if (subject) subject.textContent = letter.subject || "A letter for you";
          if (preview) preview.textContent = String(letter.body || "").replace(/\s+/g, " ").slice(0, 115);
        } catch (error) {
          console.warn("Sent preview could not be decrypted.", error);
          const card = document.querySelector(`[data-letter-card="${CSS.escape(item.id)}"]`);
          const subject = card?.querySelector("[data-letter-subject]");
          const preview = card?.querySelector("[data-letter-preview]");
          if (subject) subject.textContent = "Sent copy unavailable";
          if (preview) preview.textContent = "The encrypted copy could not be opened on this device.";
        }
      }
    } catch (error) { console.warn("Sent previews unavailable.", error); }
  }

  async function verifyTrust(identity, purpose) {
    const trust = window.MARVEA_MAIL_TRUST;
    if (!trust) throw new Error("Mail identity trust module is unavailable.");
    const status = await trust.inspect(identity);
    if (status.status === "key-changed") {
      throw new Error(`${purpose} key has changed. This letter is blocked. Do not approve a replacement key in this version.`);
    }
    if (status.status === "first-use") {
      const fingerprint = status.fingerprint;
      const approved = typeof window.marveaConfirm === "function"
        ? await window.marveaConfirm({ title: "Verify Mail identity", message: `FIRST-TIME MARVÉA MAIL IDENTITY\n\nUsername: @${identity.username}\nFingerprint: ${fingerprint}\n\nCompare this fingerprint with the person through a separate trusted channel. Approve only if it matches exactly.`, confirmText: "I VERIFIED IT" })
        : false;
      if (!approved) throw new Error("Identity was not confirmed. No letter was sent or opened.");
      await trust.trustFirstUse(identity);
    }
    return trust.assertTrusted(identity);
  }

  function paginateLetterText(value, maxChars = 1050) {
    const text = String(value || "").trim();
    if (!text) return [""];
    if (text.includes("\f")) return text.split("\f").map(part => part.trim()).filter(Boolean);
    const paragraphs = text.split(/\n\s*\n/);
    const pages = []; let page = "";
    for (const paragraph of paragraphs) {
      let remaining = paragraph;
      while (remaining.length > maxChars) {
        let cut = remaining.lastIndexOf(" ", maxChars);
        if (cut < maxChars * .55) cut = maxChars;
        const piece = remaining.slice(0, cut).trim();
        if (page) { pages.push(page); page = ""; }
        pages.push(piece); remaining = remaining.slice(cut).trim();
      }
      const candidate = page ? `${page}\n\n${remaining}` : remaining;
      if (candidate.length > maxChars && page) { pages.push(page); page = remaining; }
      else page = candidate;
    }
    if (page) pages.push(page);
    return pages.length ? pages : [text];
  }

  function renderOpenedLetterPage() {
    const opened = state.openedLetter;
    const content = opened?.direct ? $("mailDirectContent") : $("mailContent");
    const body = content?.querySelector(".mail-letter-body");
    if (!opened || !body) return;
    const pages = opened.pages || [opened.body || ""];
    const index = Math.max(0, Math.min(opened.pageIndex || 0, pages.length - 1));
    opened.pageIndex = index;
    body.textContent = pages[index];
    const indicator = content.querySelector(".mail-page-indicator");
    if (indicator) indicator.textContent = `${index + 1} / ${pages.length}`;
    const prev = content.querySelector("[data-mail-page-prev]");
    const next = content.querySelector("[data-mail-page-next]");
    if (prev) prev.disabled = index === 0;
    if (next) next.disabled = index >= pages.length - 1;
  }

  function changeLetterPage(delta) {
    if (!state.openedLetter) return;
    state.openedLetter.pageIndex = Math.max(0, Math.min((state.openedLetter.pages?.length || 1) - 1, (state.openedLetter.pageIndex || 0) + delta));
    renderOpenedLetterPage();
  }

  async function openLetter(id, folder, direct = false) {
    if (state.busy) return;
    const item = state.letters.find(letter => letter.id === id);
    if (!item) return;
    state.busy = true;
    const content = direct ? $("mailDirectContent") : $("mailContent");
    try {
      const uid = activeUID();
      let letter, displayPeer, backFolder;
      if (folder === "sent") {
        if (!item.senderCopy) throw new Error("This is an older sent letter. It was saved before encrypted sender copies were added, so its contents cannot be recovered from Sent.");
        const me = await window.MARVEA_MAIL_CRYPTO.getPublicIdentity();
        assertSameAccount(uid);
        const ownBundle = { ...me.publicBundle, uid };
        if (item.senderCopy.senderFingerprint !== me.fingerprint) throw new Error("Your sender-copy fingerprint does not match this device. Letter blocked.");
        letter = await window.MARVEA_MAIL_CRYPTO.decryptFromSender(item.senderCopy, ownBundle);
        displayPeer = `TO · @${item.recipientUsername || "unknown"}`;
        backFolder = "sent";
      } else {
        const sender = await window.MARVEA_MAIL_KEYS.lookupByUID(item.senderUID);
        assertSameAccount(uid);
        if (item.packet.senderFingerprint !== sender.fingerprint) throw new Error("Sender fingerprint does not match the registered identity. Letter blocked.");
        await verifyTrust(sender, "Sender");
        assertSameAccount(uid);
        letter = await window.MARVEA_MAIL_CRYPTO.decryptFromSender(item.packet, sender.publicBundle);
        displayPeer = `FROM · @${sender.username}`;
        backFolder = "inbox";
        if (!item.readAt) {
          item.readAt = new Date().toISOString();
          item.readLocally = true;
          try { rememberLocallyRead(id, uid); }
          catch (localReadError) { console.warn("Local READ state could not be saved.", localReadError); }

          try {
            await window.marveaDB.collection(LETTERS).doc(id).update({
              readAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            item.readLocally = false;
          } catch (readError) {
            console.warn("Firestore did not accept readAt; local READ state was retained.", readError);
          }
        }
      }
      assertSameAccount(uid);
      if (!content) return;
      const paperOptions = ["classic", "blush", "lavender", "blue", "sage", "rose"];
      const paper = paperOptions.includes(letter.paper) ? letter.paper : "classic";
      state.openedLetter = { id, folder, subject: letter.subject || "A letter for you", body: letter.body || "", pages: paginateLetterText(letter.body || ""), pageIndex: 0, paper, peer: displayPeer, direct, secretBouquet: folder === "inbox" ? (letter.secretBouquet || null) : null, secretCatGift: folder === "inbox" ? (letter.secretCatGift || null) : null, sender: item.senderUsername || "a friend" };
      content.innerHTML = `<article class="mail-draft-card mail-letter-view"><div class="mail-draft-meta">${folder === "inbox" ? '<span class="mail-read-mark">READ</span> · ' : ''}${escapeHTML(displayPeer)} · ${escapeHTML(formatDate(item.createdAt))}</div><section class="mail-letter-sheet paper-${paper}"><div class="mail-letter-decoration" aria-hidden="true"></div><h3>${escapeHTML(letter.subject || "A letter for you")}</h3><p class="mail-letter-body"></p></section><nav class="mail-page-nav" aria-label="Letter pages"><button type="button" data-mail-page-prev onclick="MARVEA_MAIL.previousPage()">PREVIOUS</button><span class="mail-page-indicator">1 / 1</span><button type="button" data-mail-page-next onclick="MARVEA_MAIL.nextPage()">NEXT PAGE</button></nav><div class="mail-draft-actions"><button type="button" id="mailSaveOpenedKeepsake">SAVE TO KEEPSAKES</button><button type="button" id="mailSaveOpenedJournal">SAVE TO JOURNAL</button><button type="button" id="mailDeleteOpenedLetter">DELETE LETTER</button><button type="button" id="mailBackToFolder">${direct ? "CLOSE LETTER" : `BACK TO ${backFolder.toUpperCase()}`}</button></div></article>`;
      $("mailSaveOpenedKeepsake")?.addEventListener("click", saveOpenedToKeepsakes);
      $("mailSaveOpenedJournal")?.addEventListener("click", saveOpenedToJournal);
      $("mailDeleteOpenedLetter")?.addEventListener("click", () => void deleteOpenedLetter());
      $("mailBackToFolder")?.addEventListener("click", () => direct ? closeDirectLetter() : void loadFolder(backFolder));
      renderOpenedLetterPage();
      if (state.openedLetter.secretBouquet) showSecretBouquetGift(state.openedLetter);
      if (state.openedLetter.secretCatGift) showSecretCatGift(state.openedLetter);
    } catch (error) {
      console.error("Letter verification/decryption failed.", error);
      if (direct) {
        const directContent = $("mailDirectContent");
        if (directContent) directContent.innerHTML = `<div class="mail-empty"><h3>Letter could not be opened</h3><p>${escapeHTML(error.message)}</p></div>`;
      } else showMessage("Letter could not be opened", error.message);
      window.toast?.(error.message);
    } finally {
      state.busy = false;
    }
  }

  function showSecretCatGift(opened) {
    if (!opened || document.querySelector(".mail-secret-gift-overlay")) return;
    const uid = activeUID();
    const shelfKey = `marvea_secret_blooms_v1_${uid}`;
    let shelf = [];
    try { shelf = JSON.parse(localStorage.getItem(shelfKey) || "[]"); } catch (_) { shelf = []; }
    if (Array.isArray(shelf) && shelf.some(item => item && item.letterID === opened.id)) return;
    const catId = String(opened.secretCatGift.catId || "cream-pink-lilies");
    const valid = ["cream-pink-lilies","gray-daisies","orange-tulips","white-blue-hydrangea","calico-roses","silver-lavender","charcoal-bells","cream-sunflower","blackwhite-pink-tulips","orange-heart","orange-cake","orange-party"];
    const safeCat = valid.includes(catId) ? catId : valid[0];
    const overlay = document.createElement("div");
    overlay.className = "mail-secret-gift-overlay";
    overlay.innerHTML = `<section class="mail-secret-gift-card mail-cat-receive-card" role="dialog" aria-modal="true" aria-label="A little cat gift">
      <p class="mail-eyebrow">A LITTLE SURPRISE FOR YOU</p>
      <div class="mail-cat-gift-art"><img src="assets/cat-gifts/${safeCat}.webp" alt="A kitten bringing a flower gift"></div>
      <p class="mail-secret-gift-from">A little gift from @${escapeHTML(opened.sender || "a friend")}.</p>
      <button type="button" class="mail-secret-gift-accept">ACCEPT GIFT</button>
      <button type="button" class="mail-secret-gift-later">NOT NOW</button>
    </section>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector(".mail-secret-gift-later")?.addEventListener("click", close);
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    const accept = overlay.querySelector(".mail-secret-gift-accept");
    let accepting = false;
    accept?.addEventListener("click", () => {
      if (accepting) return;
      accepting = true; accept.disabled = true; accept.textContent = "ADDING TO GIFTS…";
      try {
        if (activeUID() !== uid) throw new Error("Account changed. Reopen the letter.");
        let current = [];
        try { current = JSON.parse(localStorage.getItem(shelfKey) || "[]"); } catch (_) { current = []; }
        if (!Array.isArray(current)) current = [];
        if (!current.some(item => item && item.letterID === opened.id)) {
          current.unshift({ giftType: "cat", catId: safeCat, letterID: opened.id, sender: opened.sender || "a friend", receivedAt: new Date().toISOString(), subject: opened.subject || "A little letter for you", body: opened.body || "", paper: opened.paper || "classic" });
          localStorage.setItem(shelfKey, JSON.stringify(current));
          // Include accepted gifts in the encrypted cross-device sync snapshot.
          window.MARVEA_SYNC?.markLocalChange?.();
        }
        close(); window.renderSecretBloomsShelf?.(); window.toast?.("Cat gift added to Gifts.");
      } catch (error) { accepting = false; accept.disabled = false; accept.textContent = "ACCEPT GIFT"; console.error("Cat gift save failed:", error); window.toast?.("Could not save this gift on this device."); }
    });
  }

  function showSecretBouquetGift(opened) {
    if (!opened || document.querySelector(".mail-secret-gift-overlay")) return;

    // An accepted bouquet is final: never show its accept prompt again.
    const uid = activeUID();
    const shelfKey = `marvea_secret_blooms_v1_${uid}`;
    let acceptedGifts = [];
    try { acceptedGifts = JSON.parse(localStorage.getItem(shelfKey) || "[]"); } catch (_) { acceptedGifts = []; }
    if (Array.isArray(acceptedGifts) && acceptedGifts.some(item => item && item.letterID === opened.id)) return;

    const bouquetId = opened.secretBouquet.bouquetId || opened.secretBouquet.flowerAsset || "pastel-garden-mix";
    const artwork = typeof window.createSecretBouquetArtwork === "function"
      ? window.createSecretBouquetArtwork(bouquetId)
      : "<div class=\"mail-secret-gift-fallback\">💐</div>";
    const overlay = document.createElement("div");
    overlay.className = "mail-secret-gift-overlay";
    overlay.innerHTML = `<section class="mail-secret-gift-card" role="dialog" aria-modal="true" aria-label="A little gift">
      <p class="mail-eyebrow">A LITTLE GIFT FOR YOU</p>
      <div class="mail-secret-gift-art">${artwork}</div>
      <h3></h3>
      <p class="mail-secret-gift-from">A little gift from @${escapeHTML(opened.sender || "a friend")}.</p>
      <button type="button" class="mail-secret-gift-accept">ACCEPT BOUQUET</button>
      <button type="button" class="mail-secret-gift-later">NOT NOW</button>
    </section>`;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector(".mail-secret-gift-later")?.addEventListener("click", close);
    overlay.addEventListener("click", event => { if (event.target === overlay) close(); });
    const acceptButton = overlay.querySelector(".mail-secret-gift-accept");
    let accepting = false;
    acceptButton?.addEventListener("click", () => {
      if (accepting) return;
      accepting = true;
      if (acceptButton) {
        acceptButton.disabled = true;
        acceptButton.textContent = "ADDING TO GIFTS…";
      }
      try {
        const currentUID = activeUID();
        if (currentUID !== uid) throw new Error("Account changed. Please reopen the letter.");
        const key = shelfKey;
        let shelf = [];
        try { shelf = JSON.parse(localStorage.getItem(key) || "[]"); } catch (_) { shelf = []; }
        if (!Array.isArray(shelf)) shelf = [];
        if (!shelf.some(item => item && item.letterID === opened.id)) {
          shelf.unshift({
            letterID: opened.id,
            bouquetId,
            seed: opened.secretBouquet.seed || null,
            sender: String(opened.sender || "a friend").slice(0, 32),
            subject: String(opened.subject || "A little gift for you").slice(0, 160),
            body: String(opened.body || ""),
            paper: opened.paper || "classic",
            receivedAt: new Date().toISOString()
          });
          localStorage.setItem(key, JSON.stringify(shelf.slice(0, 100)));
          // Keep bouquet acceptance and the Gifts shelf consistent across devices.
          window.MARVEA_SYNC?.markLocalChange?.();
        }
        window.renderSecretBloomsShelf?.();
        window.toast?.("Gift added to Gifts.");
        close();
      } catch (error) {
        accepting = false;
        if (acceptButton) {
          acceptButton.disabled = false;
          acceptButton.textContent = "ACCEPT BOUQUET";
        }
        console.error("Secret bouquet could not be saved:", error);
        window.toast?.("Could not save this bouquet on this device.");
      }
    });
  }

  async function saveOpenedToKeepsakes() {
    const opened = state.openedLetter;
    const button = $("mailSaveOpenedKeepsake");
    if (!opened || button?.disabled) return;
    if (typeof window.addMailLetterToKeepsakes !== "function") {
      window.toast?.("Keepsakes storage is unavailable.");
      return;
    }
    if (button) { button.disabled = true; button.textContent = "SAVING…"; }
    try {
      const saved = await window.addMailLetterToKeepsakes(opened);
      if (saved) { if (button) button.textContent = "SAVED TO KEEPSAKES"; }
      else if (button) { button.disabled = false; button.textContent = "SAVE TO KEEPSAKES"; }
    } catch (error) {
      console.error("Save to Keepsakes failed.", error);
      window.toast?.(error.message || "Could not save to Keepsakes.");
      if (button) { button.disabled = false; button.textContent = "SAVE TO KEEPSAKES"; }
    }
  }

  async function saveOpenedToJournal() {
    const opened = state.openedLetter;
    const button = $("mailSaveOpenedJournal");
    if (!opened || button?.disabled || typeof window.saveMailLetterToJournal !== "function") return;
    if (button) { button.disabled = true; button.textContent = "SAVING…"; }
    try {
      const saved = await window.saveMailLetterToJournal(opened);
      if (saved) { if (button) button.textContent = "SAVED TO JOURNAL"; }
      else if (button) { button.disabled = false; button.textContent = "SAVE TO JOURNAL"; }
    } catch (error) {
      console.error("Save to Journal failed.", error);
      window.toast?.(error.message || "Could not save to Journal.");
      if (button) { button.disabled = false; button.textContent = "SAVE TO JOURNAL"; }
    }
  }

  async function deleteLetterFromList(letterID, folder, button) {
    if (state.busy) return;
    const approved = typeof window.marveaConfirm === "function"
      ? await window.marveaConfirm({ title: "Delete this letter?", message: "It will disappear from this mailbox. The other person's copy will remain untouched.", confirmText: "DELETE", danger: true })
      : false;
    if (!approved) return;
    const uid = activeUID();
    const item = state.letters.find(letter => letter.id === letterID);
    if (!item) return;
    const previousLetters = state.letters;
    state.letters = previousLetters.filter(letter => letter.id !== letterID);
    renderLetters(folder);
    state.busy = true;
    if (button) button.disabled = true;
    try {
      const ownerField = folder === "inbox" ? "recipientUID" : "senderUID";
      const deleteField = folder === "inbox" ? "recipientDeletedAt" : "senderDeletedAt";
      const ref = window.marveaDB.collection(LETTERS).doc(letterID);
      const doc = await ref.get();
      assertSameAccount(uid);
      if (!doc.exists || doc.data()?.[ownerField] !== uid) throw new Error("You cannot delete this letter.");
      await ref.update({ [deleteField]: firebase.firestore.FieldValue.serverTimestamp() });
      assertSameAccount(uid);
      window.toast?.("Letter deleted.");
    } catch (error) {
      if (window.marveaAuth?.currentUser?.uid === uid) {
        state.letters = previousLetters;
        renderLetters(folder);
      }
      window.toast?.(error.message || "Unable to delete letter.");
    } finally {
      state.busy = false;
    }
  }

  async function deleteOpenedLetter() {
    const opened = state.openedLetter;
    if (!opened || state.busy) return;
    const confirmDelete = typeof window.marveaConfirm === "function"
      ? await window.marveaConfirm({ title: "Delete this letter?", message: "This letter will be removed from your mailbox. This cannot be undone.", confirmText: "DELETE", danger: true })
      : false;
    if (!confirmDelete) return;
    state.busy = true;
    try {
      const uid = activeUID();
      const ownerField = opened.folder === "inbox" ? "recipientUID" : "senderUID";
      const deleteField = opened.folder === "inbox" ? "recipientDeletedAt" : "senderDeletedAt";
      const doc = await window.marveaDB.collection(LETTERS).doc(opened.id).get();
      assertSameAccount(uid);
      if (!doc.exists || doc.data()?.[ownerField] !== uid) throw new Error("You cannot delete this letter.");
      await window.marveaDB.collection(LETTERS).doc(opened.id).update({
        [deleteField]: firebase.firestore.FieldValue.serverTimestamp()
      });
      assertSameAccount(uid);
      state.openedLetter = null;
      if (opened.direct) closeDirectLetter();
      else await loadFolder(opened.folder);
      window.toast?.("Letter deleted.");
    } catch (error) {
      window.toast?.(error.message || "Unable to delete letter.");
    } finally { state.busy = false; }
  }

  function renderDrafts() {
    const content = $("mailContent");
    if (!content) return;
    if (!state.drafts.length) {
      showMessage("No drafts yet", "Your unfinished letters will be kept here.");
      return;
    }
    content.innerHTML = state.drafts.map(draft => `
      <article class="mail-draft-card">
        <div class="mail-draft-meta">DRAFT · ${escapeHTML(formatDate(draft.updatedAt))}</div>
        <strong>${escapeHTML(draft.subject || "A letter for you")}</strong>
        <p>To: @${escapeHTML(draft.recipient)}<br>${escapeHTML(String(draft.body || "").slice(0,180))}</p>
        <div class="mail-draft-actions"><button type="button" data-edit="${escapeHTML(draft.id)}">EDIT DRAFT</button></div>
      </article>`).join("");
    content.querySelectorAll("[data-edit]").forEach(button =>
      button.addEventListener("click", () => editDraft(button.dataset.edit))
    );
  }

  function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    })[char]);
  }

  const MAIL_PAPERS = ["classic", "blush", "lavender", "blue", "sage", "rose"];

  function getSelectedPaper() {
    const value = $("mailPaperValue")?.value || "classic";
    return MAIL_PAPERS.includes(value) ? value : "classic";
  }

  function setSelectedPaper(value) {
    const paper = MAIL_PAPERS.includes(value) ? value : "classic";
    const hidden = $("mailPaperValue");
    if (hidden) hidden.value = paper;
    document.querySelectorAll(".mail-paper-option").forEach(button => {
      const active = button.dataset.paper === paper;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function secretBouquetEnabled() {
    return $("mailSecretBouquetToggle")?.getAttribute("aria-pressed") === "true";
  }

  const SECRET_CAT_IDS = ["cream-pink-lilies","gray-daisies","orange-tulips","white-blue-hydrangea","calico-roses","silver-lavender","charcoal-bells","cream-sunflower","blackwhite-pink-tulips","orange-heart","orange-cake","orange-party"];
  let selectedSecretCat = SECRET_CAT_IDS[0];
  function catGiftEnabled() { return $("mailCatGiftToggle")?.getAttribute("aria-pressed") === "true"; }
  function setSelectedSecretCat(value) {
    selectedSecretCat = SECRET_CAT_IDS.includes(value) ? value : SECRET_CAT_IDS[0];
    document.querySelectorAll(".mail-cat-option").forEach(button => {
      const active = button.dataset.cat === selectedSecretCat;
      button.classList.toggle("active", active); button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    renderCatGiftPreview();
  }
  function setCatGiftEnabled(enabled) {
    const button = $("mailCatGiftToggle"); if (!button) return;
    button.setAttribute("aria-pressed", enabled ? "true" : "false"); button.classList.toggle("active", !!enabled);
    const field = $("mailCatGiftField"); if (field) field.hidden = !enabled;
    renderCatGiftPreview();
  }
  function renderCatGiftPreview() {
    const preview = $("mailCatGiftPreview"); if (!preview) return;
    preview.innerHTML = catGiftEnabled() ? `<img src="assets/cat-gifts/${selectedSecretCat}.webp" alt="Selected cat gift">` : "";
  }

  const SECRET_BOUQUET_IDS = [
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
    "peony-hydrangea-dream",
  ];
  let selectedSecretBouquet = "classic-red-roses";

  function setSelectedSecretBouquet(value) {
    selectedSecretBouquet = SECRET_BOUQUET_IDS.includes(value) ? value : "classic-red-roses";
    const hidden = $("mailSecretFlowerValue");
    if (hidden) hidden.value = selectedSecretBouquet;
    document.querySelectorAll(".mail-flower-option").forEach(button => {
      const active = button.dataset.bouquet === selectedSecretBouquet;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    renderSecretBouquetPreview();
  }

  function setSecretBouquetEnabled(enabled) {
    const button = $("mailSecretBouquetToggle");
    if (!button) return;
    button.setAttribute("aria-pressed", enabled ? "true" : "false");
    button.classList.toggle("active", !!enabled);
    button.title = enabled ? "Flower gift attached" : "Attach a flower gift";
    const flowers = $("mailSecretFlowerField");
    if (flowers) flowers.hidden = !enabled;
    const wrappers = $("mailSecretWrapperField");
    if (wrappers) wrappers.hidden = true;
    renderSecretBouquetPreview();
  }

  function renderSecretBouquetPreview() {
    const preview = $("mailSecretBouquetPreview");
    if (!preview) return;
    if (!secretBouquetEnabled()) { preview.innerHTML = ""; return; }
    preview.innerHTML = typeof window.createSecretBouquetArtwork === "function"
      ? window.createSecretBouquetArtwork(selectedSecretBouquet)
      : "";
  }

  function compose() {
    $("mailComposeForm")?.reset();
    setSelectedPaper("classic");
    setSelectedSecretBouquet("classic-red-roses");
    setSecretBouquetEnabled(false);
    setSelectedSecretCat(SECRET_CAT_IDS[0]);
    setCatGiftEnabled(false);
    $("mailComposeOverlay")?.classList.add("open");
    $("mailComposeOverlay")?.setAttribute("aria-hidden", "false");
  }

  function closeCompose() {
    $("mailComposeOverlay")?.classList.remove("open");
    $("mailComposeOverlay")?.setAttribute("aria-hidden", "true");
  }

  function saveDraft(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const recipient = String(formData.get("recipient") || "").trim();
    const subject = String(formData.get("subject") || "").trim();
    const body = String(formData.get("body") || "").trim();
    if (!/^[A-Za-z0-9_]{3,20}$/.test(recipient)) {
      window.toast?.("Enter a valid MARVÉA username.");
      return;
    }
    if (!body) { window.toast?.("Your letter is empty."); return; }
    try {
      loadDrafts();
      state.drafts.unshift({
        id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(16).slice(2)}`,
        recipient, subject: subject || "A letter for you", body,
        paper: getSelectedPaper(),
        secretBouquet: secretBouquetEnabled(),
        secretBouquetId: selectedSecretBouquet,
        secretCatGift: catGiftEnabled(),
        secretCatGiftId: selectedSecretCat,
        updatedAt: new Date().toISOString()
      });
      saveDrafts();
      closeCompose();
      void selectFolder("drafts");
      window.toast?.("Draft saved on this device.");
    } catch (error) {
      console.error("Draft save failed.", error);
      window.toast?.("Unable to save this draft.");
    }
  }

  async function sendSecureLetter() {
    if (state.busy) return;
    const form = $("mailComposeForm");
    if (!form?.reportValidity()) return;

    const data = new FormData(form);
    const recipientName = String(data.get("recipient") || "").trim().toLowerCase();
    const subject = String(data.get("subject") || "").trim();
    const body = String(data.get("body") || "").trim();
    if (!/^[a-z0-9_]{3,20}$/.test(recipientName)) {
      window.toast?.("Enter a valid MARVÉA username.");
      return;
    }
    if (!body) { window.toast?.("Your letter is empty."); return; }

    state.busy = true;
    const button = $("mailSendBtn");
    const originalLabel = button?.textContent || "SEND SECURE LETTER";
    if (button) button.disabled = true;
    let delivered = false;
    let sendStage = "STARTING";

    try {
      const uid = activeUID();

      sendStage = "CHECKING ACCOUNT";
      setSendStage(button, "CHECKING ACCOUNT…");
      await withTimeout(prepareSecureMail(), 20000, "Account/key preparation");
      assertSameAccount(uid);

      sendStage = "CHECKING RECIPIENT";
      setSendStage(button, "CHECKING RECIPIENT…");
      // Username and public-key resolution require two Firestore reads.
      // On slower mobile connections, 20 seconds can expire before both reads finish.
      const recipient = await withTimeout(
        window.MARVEA_MAIL_KEYS.lookupByUsername(recipientName),
        45000,
        "Recipient lookup"
      );
      assertSameAccount(uid);

      sendStage = "VERIFYING IDENTITY";
      setSendStage(button, "VERIFYING IDENTITY…");
      await withTimeout(verifyTrust(recipient, "Recipient"), 60000, "Recipient verification");
      assertSameAccount(uid);

      const letterContent = { subject, body, paper: getSelectedPaper() };
      if (secretBouquetEnabled()) {
        letterContent.secretBouquet = { version: 2, bouquetId: selectedSecretBouquet };
      }
      if (catGiftEnabled()) {
        letterContent.secretCatGift = { version: 1, catId: selectedSecretCat };
      }
      sendStage = "ENCRYPTING";
      setSendStage(button, "ENCRYPTING…");
      const packet = await withTimeout(
        window.MARVEA_MAIL_CRYPTO.encryptForRecipient(letterContent, recipient.publicBundle),
        25000,
        "Recipient encryption"
      );
      assertSameAccount(uid);

      const senderCopy = await withTimeout(
        window.MARVEA_MAIL_CRYPTO.encryptSenderCopy(letterContent),
        25000,
        "Sent-copy encryption"
      );
      assertSameAccount(uid);

      sendStage = "SENDING";
      setSendStage(button, "SENDING…");
      const myUsername = String(window.marveaAuth.currentUser.displayName || "").trim().toLowerCase();
      const letterRef = window.marveaDB.collection(LETTERS).doc();

      // Firestore rules require both encrypted packets and readAt:null.
      // Do not race a committed write against a client timeout.
      await letterRef.set({
        format: 1,
        senderUID: uid,
        recipientUID: recipient.uid,
        senderUsername: myUsername,
        recipientUsername: recipient.username,
        packet,
        senderCopy,
        readAt: null,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      assertSameAccount(uid);
      delivered = true;
      closeCompose();
      form.reset();
      window.toast?.("Letter sent securely.");
      state.folder = "sent";
      document.querySelectorAll(".mail-tab").forEach(tab =>
        tab.classList.toggle("active", tab.dataset.folder === "sent")
      );
      showMessage("Letter sent", "Your encrypted letter was delivered.");
    } catch (error) {
      console.error(`Secure letter send failed during ${sendStage}:`, error);
      const code = String(error?.code || "");
      let message = error?.message || "Unable to send the letter.";
      if (sendStage === "CHECKING RECIPIENT") {
        if (code.includes("permission-denied")) {
          message = "Cannot read the recipient account or Mail key. Check the Firestore get rules for usernames and mailKeys.";
        } else if (code.includes("unavailable") || code.includes("network") || /timed out/i.test(message)) {
          message = "Recipient lookup timed out. Check the connection, then try again. If it keeps happening, check Firestore read access for usernames and mailKeys.";
        } else {
          message = `Recipient lookup failed: ${message}`;
        }
      } else if (code.includes("permission-denied")) {
        message = "Firestore denied the send. Check the mailLetters create rule and its senderCopy validation.";
      } else if (code.includes("unavailable") || code.includes("network")) {
        message = "Connection problem while sending. Check Sent before retrying.";
      }
      window.toast?.(message);
    } finally {
      state.busy = false;
      if (button) {
        button.disabled = false;
        setSendStage(button, originalLabel);
      }
    }

    if (delivered) {
      try { await selectFolder("sent"); }
      catch (refreshError) {
        console.warn("Sent refresh failed after successful delivery.", refreshError);
        showMessage("Letter sent", "Your letter was delivered. Reopen Sent to refresh the folder.");
      }
    }
  }

  function editDraft(id) {
    const draft = state.drafts.find(item => item.id === id);
    if (!draft) return;
    const form = $("mailComposeForm");
    if (!form) return;
    form.elements.recipient.value = draft.recipient;
    form.elements.subject.value = draft.subject;
    form.elements.body.value = draft.body;
    setSelectedPaper(draft.paper || "classic");
    setSelectedSecretBouquet(draft.secretBouquetId || "classic-red-roses");
    setSecretBouquetEnabled(!!draft.secretBouquet);
    setSelectedSecretCat(draft.secretCatGiftId || SECRET_CAT_IDS[0]);
    setCatGiftEnabled(!!draft.secretCatGift);
    state.drafts = state.drafts.filter(item => item.id !== id);
    try { saveDrafts(); } catch (error) { console.error(error); }
    $("mailComposeOverlay")?.classList.add("open");
    $("mailComposeOverlay")?.setAttribute("aria-hidden", "false");
  }

  const paperOptions = $("mailPaperOptions");
  if (paperOptions && !paperOptions.dataset.marveaMailBound) {
    paperOptions.dataset.marveaMailBound = "true";
    paperOptions.addEventListener("click", event => {
      const button = event.target.closest("[data-paper]");
      if (!button) return;
      setSelectedPaper(button.dataset.paper);
    });
  }

  const secretToggle = $("mailSecretBouquetToggle");
  if (secretToggle && !secretToggle.dataset.marveaMailBound) {
    secretToggle.dataset.marveaMailBound = "true";
    secretToggle.addEventListener("click", () => { const enabled = !secretBouquetEnabled(); if (enabled) setCatGiftEnabled(false); setSecretBouquetEnabled(enabled); });
  }
  const catToggle = $("mailCatGiftToggle");
  if (catToggle && !catToggle.dataset.marveaMailBound) {
    catToggle.dataset.marveaMailBound = "true";
    catToggle.addEventListener("click", () => {
      const enabled = !catGiftEnabled();
      if (enabled) setSecretBouquetEnabled(false);
      setCatGiftEnabled(enabled);
    });
  }
  const catOptions = $("mailCatGiftField");
  if (catOptions && !catOptions.dataset.marveaMailBound) {
    catOptions.dataset.marveaMailBound = "true";
    catOptions.addEventListener("click", event => {
      const button = event.target.closest("[data-cat]");
      if (button) setSelectedSecretCat(button.dataset.cat);
    });
  }
  const flowerOptions = $("mailSecretFlowerOptions");
  if (flowerOptions && !flowerOptions.dataset.marveaMailBound) {
    flowerOptions.dataset.marveaMailBound = "true";
    flowerOptions.addEventListener("click", event => {
      const button = event.target.closest("[data-bouquet]");
      if (button) setSelectedSecretBouquet(button.dataset.bouquet);
    });
  }

  const composeForm = $("mailComposeForm");
  if (composeForm && !composeForm.dataset.marveaMailBound) {
    composeForm.dataset.marveaMailBound = "true";
    composeForm.addEventListener("submit", saveDraft);
  }
  const sendButton = $("mailSendBtn");
  if (sendButton && !sendButton.dataset.marveaMailBound) {
    sendButton.dataset.marveaMailBound = "true";
    sendButton.addEventListener("click", event => {
      event.preventDefault();
      void sendSecureLetter();
    });
  }
  if (!composeForm || !sendButton) console.error("MARVÉA MAIL: compose form or send button is missing from index.html.");

  window.MARVEA_MAIL = Object.freeze({
    open, close, selectFolder, compose, closeCompose, saveDraft, sendSecureLetter,
    startRealtime, stopRealtime,
    openInboxFromArrival: openArrivalLetter,
    openDirectLetter: openIncomingLetterDirect,
    closeDirectLetter,
    dismissArrival: () => dismissArrival(false),
    nextPage: () => changeLetterPage(1),
    previousPage: () => changeLetterPage(-1)
  });
})();
