// Your keys, locked with a passphrase: AES-GCM, with a key made from the passphrase by PBKDF2.
// Only the locked keys are saved. Unlocked, they stay in the browser's memory until Chrome closes.
// No browser storage in here, so the tests can use it too.

const ROUNDS = 600_000;
const toText = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBytes = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function secretFrom(passphrase, salt, rounds = ROUNDS) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveBits"]);
  return toText(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, base, 256));
}

/** `secret` is the key made from the passphrase. It's what stays in memory, so the passphrase itself is never kept. */
export async function seal(keys, secret, salt, rounds = ROUNDS) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aes = await crypto.subtle.importKey("raw", toBytes(secret), "AES-GCM", false, ["encrypt"]);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, new TextEncoder().encode(JSON.stringify(keys)));
  return { salt, iv: toText(iv), data: toText(data), rounds };
}

/** Locks { key, groqKey }. Gives what is saved, and the secret to keep in memory. */
export async function lockKeys(keys, passphrase) {
  if (passphrase.length < 8) throw new Error("Choose a passphrase of at least 8 characters.");
  const salt = toText(crypto.getRandomValues(new Uint8Array(16)));
  const secret = await secretFrom(passphrase, toBytes(salt));
  return { locked: await seal(keys, secret, salt), secret };
}

export async function unlockKeys(locked, passphrase) {
  const secret = await secretFrom(passphrase, toBytes(locked.salt), locked.rounds);
  try {
    const aes = await crypto.subtle.importKey("raw", toBytes(secret), "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: toBytes(locked.iv) }, aes, toBytes(locked.data));
    const { key = "", groqKey = "" } = JSON.parse(new TextDecoder().decode(plain));
    return { keys: { key, groqKey }, secret };
  } catch {
    throw new Error("That passphrase isn't right.");
  }
}
