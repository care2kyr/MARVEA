
/* =================================
   MARVÉA — VAULT ENCRYPTION
   AES-GCM + PBKDF2
================================= */

window.MARVEA_ENCRYPTION = (() => {

  const ITERATIONS = 310000;
  const SALT_LENGTH = 16;
  const IV_LENGTH = 12;

  function bytesToBase64(bytes) {
    let binary = "";
    const chunkSize = 0x8000;

    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(
        ...bytes.subarray(i, i + chunkSize)
      );
    }

    return btoa(binary);
  }

  function base64ToBytes(value) {
    const binary = atob(value);

    return Uint8Array.from(
      binary,
      character => character.charCodeAt(0)
    );
  }

  async function deriveKey(password, salt) {
    const passwordBytes = new TextEncoder().encode(password);

    const material = await crypto.subtle.importKey(
      "raw",
      passwordBytes,
      "PBKDF2",
      false,
      ["deriveKey"]
    );

    return crypto.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt,
        iterations: ITERATIONS,
        hash: "SHA-256"
      },
      material,
      {
        name: "AES-GCM",
        length: 256
      },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function createKey(password) {
    if (typeof password !== "string" || password.length < 12) {
      throw new Error("Password must be at least 12 characters.");
    }

    const salt = crypto.getRandomValues(
      new Uint8Array(SALT_LENGTH)
    );

    const key = await deriveKey(password, salt);

    return {
      key,
      salt: bytesToBase64(salt)
    };
  }

  async function openKey(password, encodedSalt) {
    if (typeof password !== "string" || !encodedSalt) {
      throw new Error("Invalid backup credentials.");
    }

    const salt = base64ToBytes(encodedSalt);

    if (salt.length !== SALT_LENGTH) {
      throw new Error("Invalid backup salt.");
    }

    return deriveKey(password, salt);
  }

  async function encrypt(value, key) {
    const iv = crypto.getRandomValues(
      new Uint8Array(IV_LENGTH)
    );

    const plaintext = new TextEncoder().encode(
      JSON.stringify(value)
    );

    const encrypted = await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv
      },
      key,
      plaintext
    );

    return {
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(
        new Uint8Array(encrypted)
      )
    };
  }

  async function decrypt(payload, key) {
    if (
      !payload ||
      typeof payload.iv !== "string" ||
      typeof payload.ciphertext !== "string"
    ) {
      throw new Error("Invalid encrypted payload.");
    }

    const iv = base64ToBytes(payload.iv);
    const ciphertext = base64ToBytes(payload.ciphertext);

    if (iv.length !== IV_LENGTH) {
      throw new Error("Invalid encryption IV.");
    }

    const decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv
      },
      key,
      ciphertext
    );

    const plaintext = new TextDecoder().decode(decrypted);

    return JSON.parse(plaintext);
  }

  return {
    createKey,
    openKey,
    encrypt,
    decrypt
  };

})();
