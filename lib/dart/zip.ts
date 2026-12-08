import { crc32, inflateRawSync } from "node:zlib";

const maxZipBytes = 20_000_000;
const endRecordSize = 22;
const directoryHeaderSize = 46;
const localHeaderSize = 30;

function directoryEndRecord(zip: Buffer) {
  const searchStart = Math.max(0, zip.length - endRecordSize - 0xffff);
  for (let offset = zip.length - endRecordSize; offset >= searchStart; offset--) {
    if (zip.readUInt32LE(offset) === 0x06054b50 &&
        offset + endRecordSize + zip.readUInt16LE(offset + 20) === zip.length) return offset;
  }
  return -1;
}

/** Read selected members in memory, with a limit on their combined uncompressed size. */
export function* readDartZipMembers(
  zip: Buffer,
  { label, include, maxUnpackedBytes }: { label: string; include: (name: string) => boolean; maxUnpackedBytes: number },
): Generator<Buffer, void> {
  if (zip.length > maxZipBytes || zip.length < endRecordSize) throw new Error(label + " ZIP 크기 오류");
  const end = directoryEndRecord(zip);
  if (end < 0) throw new Error(label + " ZIP 형식 오류");

  const count = zip.readUInt16LE(end + 10);
  const directoryStart = zip.readUInt32LE(end + 16);
  const directoryEnd = directoryStart + zip.readUInt32LE(end + 12);
  if (directoryEnd > end) throw new Error(label + " ZIP 디렉터리 범위 오류");

  let offset = directoryStart;
  let unpacked = 0;
  for (let index = 0; index < count; index++) {
    if (offset + directoryHeaderSize > directoryEnd || zip.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error(label + " ZIP 디렉터리 오류");
    }
    const entry = offset;
    const nameStart = entry + directoryHeaderSize;
    const nameEnd = nameStart + zip.readUInt16LE(entry + 28);
    offset = nameEnd + zip.readUInt16LE(entry + 30) + zip.readUInt16LE(entry + 32);
    if (offset > directoryEnd) throw new Error(label + " ZIP 항목 이름 범위 오류");
    if (!include(zip.subarray(nameStart, nameEnd).toString("utf8"))) continue;

    const method = zip.readUInt16LE(entry + 10);
    const packedSize = zip.readUInt32LE(entry + 20);
    const size = zip.readUInt32LE(entry + 24);
    const local = zip.readUInt32LE(entry + 42);
    unpacked += size;
    if (unpacked > maxUnpackedBytes || (zip.readUInt16LE(entry + 8) & 1) ||
        local + localHeaderSize > directoryStart || zip.readUInt32LE(local) !== 0x04034b50 ||
        (zip.readUInt16LE(local + 6) & 1) || zip.readUInt16LE(local + 8) !== method) {
      throw new Error(label + " ZIP 항목 검증 오류");
    }
    const start = local + localHeaderSize + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + packedSize > directoryStart) throw new Error(label + " ZIP 항목 범위 오류");

    const bytes = zip.subarray(start, start + packedSize);
    const output = method === 0 ? bytes : method === 8 ? inflateRawSync(bytes, { maxOutputLength: Math.max(1, size) }) : null;
    if (!output || output.length !== size || crc32(output) !== zip.readUInt32LE(entry + 16)) {
      throw new Error(label + " ZIP 무결성 오류");
    }
    yield output;
  }
}
