(function initAgentSnapZip(root, factory) {
  const api = factory();
  root.AgentSnapZip = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createZipApi() {
  const textEncoder = new TextEncoder();
  const crcTable = new Uint32Array(256);

  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    crcTable[index] = value >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let index = 0; index < bytes.length; index += 1) {
      crc = crcTable[(crc ^ bytes[index]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function concatArrays(parts) {
    const totalLength = parts.reduce((total, part) => total + part.length, 0);
    const output = new Uint8Array(totalLength);
    let offset = 0;
    for (const part of parts) {
      output.set(part, offset);
      offset += part.length;
    }
    return output;
  }

  function dosDateTime(dateInput) {
    const date = dateInput ? new Date(dateInput) : new Date();
    const validDate = Number.isNaN(date.getTime()) ? new Date() : date;
    const year = Math.max(1980, validDate.getFullYear());
    const time = (validDate.getHours() << 11) | (validDate.getMinutes() << 5) | Math.floor(validDate.getSeconds() / 2);
    const day = ((year - 1980) << 9) | ((validDate.getMonth() + 1) << 5) | validDate.getDate();
    return { time, day };
  }

  function localHeader(file, crc, offsetTime) {
    const header = new Uint8Array(30);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, offsetTime.time, true);
    view.setUint16(12, offsetTime.day, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, file.bytes.length, true);
    view.setUint32(22, file.bytes.length, true);
    view.setUint16(26, file.nameBytes.length, true);
    view.setUint16(28, 0, true);
    return header;
  }

  function centralHeader(file, crc, offset, offsetTime) {
    const header = new Uint8Array(46);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, offsetTime.time, true);
    view.setUint16(14, offsetTime.day, true);
    view.setUint32(16, crc, true);
    view.setUint32(20, file.bytes.length, true);
    view.setUint32(24, file.bytes.length, true);
    view.setUint16(28, file.nameBytes.length, true);
    view.setUint16(30, 0, true);
    view.setUint16(32, 0, true);
    view.setUint16(34, 0, true);
    view.setUint16(36, 0, true);
    view.setUint32(38, 0, true);
    view.setUint32(42, offset, true);
    return header;
  }

  function endOfCentralDirectory(fileCount, centralSize, centralOffset) {
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(4, 0, true);
    view.setUint16(6, 0, true);
    view.setUint16(8, fileCount, true);
    view.setUint16(10, fileCount, true);
    view.setUint32(12, centralSize, true);
    view.setUint32(16, centralOffset, true);
    view.setUint16(20, 0, true);
    return end;
  }

  async function normalizeBytes(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof Blob !== "undefined" && data instanceof Blob) {
      return new Uint8Array(await data.arrayBuffer());
    }
    return textEncoder.encode(String(data ?? ""));
  }

  function normalizeName(name) {
    return String(name || "file").replace(/\\/g, "/").replace(/^\/+/, "");
  }

  async function createZipBytes(files) {
    const normalizedFiles = [];
    for (const file of files) {
      normalizedFiles.push({
        nameBytes: textEncoder.encode(normalizeName(file.name)),
        bytes: await normalizeBytes(file.data),
        modified: file.modified
      });
    }

    const fileParts = [];
    const centralParts = [];
    let offset = 0;

    for (const file of normalizedFiles) {
      const crc = crc32(file.bytes);
      const time = dosDateTime(file.modified);
      const local = localHeader(file, crc, time);
      const central = centralHeader(file, crc, offset, time);
      fileParts.push(local, file.nameBytes, file.bytes);
      centralParts.push(central, file.nameBytes);
      offset += local.length + file.nameBytes.length + file.bytes.length;
    }

    const centralOffset = offset;
    const centralDirectory = concatArrays(centralParts);
    const end = endOfCentralDirectory(normalizedFiles.length, centralDirectory.length, centralOffset);
    return concatArrays([...fileParts, centralDirectory, end]);
  }

  async function createZipBlob(files) {
    const bytes = await createZipBytes(files);
    return new Blob([bytes], { type: "application/zip" });
  }

  function dataUrlToBytes(dataUrl) {
    const match = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(String(dataUrl || ""));
    if (!match) throw new Error("Invalid data URL");
    const body = match[3];
    if (!match[2]) return textEncoder.encode(decodeURIComponent(body));
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }

  return {
    crc32,
    createZipBytes,
    createZipBlob,
    dataUrlToBytes
  };
});
