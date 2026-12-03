import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readZip, rewriteZip, writeZip } from "./zipScrub";

const members = [
  { name: "trace.trace", data: Buffer.from('{"error":"upstream https://rpc.example.invalid/v2/KEY12345678 failed"}\n'.repeat(50)) },
  { name: "resources/a.json", data: Buffer.from('{"ok":true}') },
  { name: "resources/b.jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x81, 0xfe, 0x7f]) },
  { name: "empty.txt", data: Buffer.alloc(0) },
];

describe("zipScrub", () => {
  it("writes a zip that the system unzip accepts and reads back the same members", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zipscrub-"));
    const file = path.join(dir, "a.zip");
    writeFileSync(file, writeZip(members));
    expect(execFileSync("unzip", ["-tq", file]).toString()).toContain("No errors");
    const back = readZip(writeZip(members));
    expect(back.map((m) => m.name)).toEqual(members.map((m) => m.name));
    expect(back.every((m, i) => m.data.equals(members[i]!.data))).toBe(true);
  });

  it("rewrites members and keeps the ones the rewrite leaves alone byte for byte", () => {
    const out = rewriteZip(writeZip(members), (_name, data) => {
      const text = data.toString("utf8");
      const clean = text.replaceAll("KEY12345678", "<redacted>");
      return clean === text ? data : Buffer.from(clean);
    });
    const back = readZip(out);
    expect(back[0]!.data.toString()).not.toContain("KEY12345678");
    expect(back[0]!.data.toString()).toContain("<redacted>");
    expect(back[2]!.data.equals(members[2]!.data)).toBe(true);
  });

  it("reads a member written with a data descriptor and deflate, as Playwright's writer does", () => {
    // local header with flag bit 3 set and zero sizes, data, descriptor; sizes only in the central directory
    const data = Buffer.from("hello hello hello hello");
    const comp = deflateRawSync(data);
    const name = Buffer.from("x.txt");
    const crc = Buffer.alloc(4);
    crc.writeUInt32LE(require("node:zlib").crc32(data) >>> 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0008, 6); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26);
    const desc = Buffer.alloc(16);
    desc.writeUInt32LE(0x08074b50, 0); crc.copy(desc, 4); desc.writeUInt32LE(comp.length, 8); desc.writeUInt32LE(data.length, 12);
    const body = Buffer.concat([local, name, comp, desc]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0008, 8); central.writeUInt16LE(8, 10);
    crc.copy(central, 16); central.writeUInt32LE(comp.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
    const cd = Buffer.concat([central, name]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(body.length, 16);
    const zip = Buffer.concat([body, cd, eocd]);
    expect(readZip(zip)[0]!.data.toString()).toBe("hello hello hello hello");
  });

  it("refuses a file that is not a zip", () => {
    expect(() => readZip(Buffer.from("not a zip at all"))).toThrow(/zip/i);
  });
});
