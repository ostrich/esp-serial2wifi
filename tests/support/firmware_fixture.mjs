import { crc32 } from "node:zlib";

export function seal(data) {
  const crc = crc32(data.subarray(0, -4));
  data.writeUInt32LE(crc >= 0x80000000 ? 0xffffffff - crc : crc + 1, data.length - 4);
  return data;
}

// Slot two, three zero-filled RAM segments, SDK XOR and CRC footers.
export function firmwareFixture(external = false) {
  const data = Buffer.alloc(1028);
  data.set([0xea, 4, 0, 1]);
  data.writeUInt32LE(0x40100000, 4);
  data.writeUInt32LE(960, 12);
  data.write(external ? "ELSDK306-MAP4-CFG2" : "ELSDK306-MAP4-CFG1", 32);
  if (external) data.write("ELUI-SHA256:" + "0".repeat(64), 100);
  data.set([0xe9, 3, 2, 0x40], 976);
  data.writeUInt32LE(0x40100000, 980);
  for (const [i, address] of [0x40100000, 0x3ffe8000, 0x3ffe8004].entries()) {
    data.writeUInt32LE(address, 984 + 12 * i);
    data.writeUInt32LE(4, 988 + 12 * i);
  }
  data[1023] = 0xef;
  return seal(data);
}
