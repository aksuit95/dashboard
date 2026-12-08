import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractDocuments } from "@/lib/events/dart-earnings";
import { extractCorpXml } from "@/lib/financials/source";

function makeZip(entries: { name: string; data: Buffer; deflated?: boolean }[]) {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const { name, data, deflated } of entries) {
    const filename = Buffer.from(name);
    const compressed = deflated ? deflateRawSync(data) : data;
    const method = deflated ? 8 : 0;
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    files.push(local, filename, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename);
    offset += local.length + filename.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

describe("DART ZIP documents", () => {
  it("selects the correct members and preserves UTF-8 and EUC-KR decoding", () => {
    const corp = "<result>삼성전자</result>";
    const header = '<?xml version="1.0" encoding="EUC-KR"?>';
    const eucKr = Buffer.concat([Buffer.from(header + "<result>"), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), Buffer.from("</result>")]);
    const zip = makeZip([
      { name: "notes.txt", data: Buffer.from("ignored") },
      { name: "reports/notice.XML", data: eucKr, deflated: true },
      { name: "CORPCODE.xml", data: Buffer.from(corp) },
    ]);
    expect(extractCorpXml(zip)).toBe(corp);
    expect(extractDocuments(zip)).toEqual([header + "<result>한글</result>", corp]);
  });

  it("enforces the combined document limit and rejects a damaged member", () => {
    const zip = makeZip([
      { name: "first.xml", data: Buffer.from("<one/>") },
      { name: "second.xml", data: Buffer.from("<two/>") },
    ]);
    expect(() => extractDocuments(zip, 11)).toThrow("ZIP 항목 검증 오류");
    expect(() => extractCorpXml(zip)).toThrow("고유번호 XML 없음");
    const damaged = makeZip([{ name: "CORPCODE.XML", data: Buffer.from("<result/>") }]);
    damaged[30 + Buffer.byteLength("CORPCODE.XML")] = 0;
    expect(() => extractCorpXml(damaged)).toThrow("ZIP 무결성 오류");
    expect(() => extractDocuments(damaged)).toThrow("ZIP 무결성 오류");
  });
});
