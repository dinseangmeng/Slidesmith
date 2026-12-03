import { describe, expect, test } from "bun:test";
import { BackupKeyError, decryptBytes, encryptBytes, importBackupKey, newBackupKey } from "../src/ops/backupCrypto.ts";
import { backupStamp, compareCounts, nextRunAt, stampsToKeep, stampTime } from "../src/ops/backupPlan.ts";

describe("backup encryption", () => {
  test("a backup survives encryption in several chunks and needs the right key", async () => {
    const key = await importBackupKey(newBackupKey());
    const data = crypto.getRandomValues(new Uint8Array(5000));
    const sealed = await encryptBytes(data, key, 1024);
    expect(sealed.length).toBeGreaterThan(data.length);
    expect(Array.from(await decryptBytes(sealed, key))).toEqual(Array.from(data));
    const other = await importBackupKey(newBackupKey());
    await expect(decryptBytes(sealed, other)).rejects.toBeInstanceOf(BackupKeyError);
  });

  test("a cut-short or altered file is refused", async () => {
    const key = await importBackupKey(newBackupKey());
    const sealed = await encryptBytes(new Uint8Array(3000).fill(7), key, 1024);
    const cutShort = sealed.subarray(0, sealed.length - 1100);
    await expect(decryptBytes(cutShort, key)).rejects.toThrow();
    const altered = new Uint8Array(sealed);
    altered[40] = altered[40]! ^ 1;
    await expect(decryptBytes(altered, key)).rejects.toThrow();
    await expect(decryptBytes(new TextEncoder().encode("hello"), key)).rejects.toThrow(/not an encrypted/);
  });

  test("an empty file still round-trips and short keys are refused", async () => {
    const key = await importBackupKey(newBackupKey());
    expect((await decryptBytes(await encryptBytes(new Uint8Array(0), key), key)).length).toBe(0);
    await expect(importBackupKey("c2hvcnQ=")).rejects.toBeInstanceOf(BackupKeyError);
  });
});

describe("backup schedule and retention", () => {
  test("stamps round-trip", () => {
    const now = new Date("2026-10-28T19:30:05.123Z");
    expect(backupStamp(now)).toBe("20261028T193005Z");
    expect(stampTime("20261028T193005Z").toISOString()).toBe("2026-10-28T19:30:05.000Z");
  });

  test("keeps the newest backup of each of the last 7 days and 4 weeks", () => {
    const stamps: string[] = [];
    for (let day = 0; day < 40; day++) stamps.push(backupStamp(new Date(Date.UTC(2026, 9, 28 - day, 19, 30))));
    stamps.push(backupStamp(new Date(Date.UTC(2026, 9, 28, 8, 0))));
    const keep = stampsToKeep(stamps);
    expect(keep.has("20261028T193000Z")).toBe(true);
    expect(keep.has("20261028T080000Z")).toBe(false);
    expect([...keep].filter((s) => s >= "20261022").length).toBe(7);
    expect(keep.size).toBeLessThanOrEqual(11);
    expect(keep.has(backupStamp(new Date(Date.UTC(2026, 8, 20, 19, 30))))).toBe(false);
  });

  test("the next run is today at 19:30 UTC, or tomorrow once that has passed", () => {
    expect(nextRunAt(new Date("2026-10-28T10:00:00Z")).toISOString()).toBe("2026-10-28T19:30:00.000Z");
    expect(nextRunAt(new Date("2026-10-28T19:30:00Z")).toISOString()).toBe("2026-10-29T19:30:00.000Z");
  });

  test("a restore only passes when every counted table matches", () => {
    expect(compareCounts({ users: 2, decks: 5 }, { users: 2, decks: 5 }).matches).toBe(true);
    const off = compareCounts({ users: 2, decks: 5 }, { users: 2, decks: 4 });
    expect(off.matches).toBe(false);
    expect(off.differences).toEqual({ decks: { expected: 5, restored: 4 } });
  });
});
