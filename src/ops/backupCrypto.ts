const MAGIC = new TextEncoder().encode("SSBK1");
const NONCE_BYTES = 12;
export const CHUNK_BYTES = 8 * 1024 * 1024;

export class BackupKeyError extends Error {}

export function newBackupKey(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");
}

export async function importBackupKey(encoded: string): Promise<CryptoKey> {
  const raw = Buffer.from(encoded, "base64");
  if (raw.length !== 32) throw new BackupKeyError("BACKUP_ENCRYPTION_KEY must be 32 random bytes in base64 (create one with: bun src/ops/backup.ts --new-key)");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function associatedData(index: number, final: boolean): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(MAGIC.length + 5));
  out.set(MAGIC, 0);
  new DataView(out.buffer).setUint32(MAGIC.length, index);
  out[MAGIC.length + 4] = final ? 1 : 0;
  return out;
}

export async function encryptBytes(data: Uint8Array, key: CryptoKey, chunkBytes = CHUNK_BYTES): Promise<Uint8Array> {
  const parts: Uint8Array[] = [MAGIC];
  const count = Math.max(1, Math.ceil(data.length / chunkBytes));
  for (let index = 0; index < count; index++) {
    const piece = data.slice(index * chunkBytes, (index + 1) * chunkBytes) as Uint8Array<ArrayBuffer>;
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: associatedData(index, index === count - 1) }, key, piece));
    const header = new Uint8Array(NONCE_BYTES + 4);
    header.set(nonce, 0);
    new DataView(header.buffer).setUint32(NONCE_BYTES, sealed.length);
    parts.push(header, sealed);
  }
  return Buffer.concat(parts);
}

export async function decryptBytes(data: Uint8Array, key: CryptoKey): Promise<Uint8Array> {
  if (data.length < MAGIC.length || !MAGIC.every((b, i) => data[i] === b)) throw new BackupKeyError("not an encrypted Slidesmith backup");
  const parts: Uint8Array[] = [];
  let offset = MAGIC.length;
  let index = 0;
  let finalSeen = false;
  while (offset < data.length) {
    const nonce = data.slice(offset, offset + NONCE_BYTES) as Uint8Array<ArrayBuffer>;
    const length = new DataView(data.buffer, data.byteOffset + offset + NONCE_BYTES, 4).getUint32(0);
    const sealed = data.slice(offset + NONCE_BYTES + 4, offset + NONCE_BYTES + 4 + length) as Uint8Array<ArrayBuffer>;
    offset += NONCE_BYTES + 4 + length;
    const final = offset >= data.length;
    try {
      parts.push(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: associatedData(index, final) }, key, sealed)));
    } catch {
      throw new BackupKeyError("decryption failed: wrong key, or the file was changed or cut short");
    }
    finalSeen = final;
    index++;
  }
  if (!finalSeen) throw new BackupKeyError("encrypted backup is empty or cut short");
  return Buffer.concat(parts);
}
