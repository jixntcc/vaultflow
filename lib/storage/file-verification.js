'use strict';

const crypto = require('crypto');

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function hasPrefix(buffer, signature) {
  return buffer.length >= signature.length && buffer.subarray(0, signature.length).equals(signature);
}

function hasOfficePackageEntries(buffer, requiredEntry) {
  // ZIP End of Central Directory must be within the final 65,557 bytes.
  const minimum = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= minimum; offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0 || eocd + 22 > buffer.length) return false;

  const diskNumber = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (diskNumber !== 0 || centralDisk !== 0 || entriesOnDisk !== totalEntries ||
      totalEntries === 0 || centralOffset + centralSize > eocd) return false;

  const names = new Set();
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > eocd || buffer.readUInt32LE(cursor) !== 0x02014b50) return false;
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const end = cursor + 46 + nameLength + extraLength + commentLength;
    if (end > eocd) return false;
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    names.add(name);
    cursor = end;
  }
  return names.has('[Content_Types].xml') && names.has(requiredEntry);
}

function isValidUtf8Text(buffer) {
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch (_) {
    return false;
  }
}

function verifyFileBuffer(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Uploaded file is empty or unreadable');
  }

  let valid = false;
  switch (mimeType) {
    case 'application/pdf':
      valid = buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'));
      break;
    case 'image/jpeg':
      valid = hasPrefix(buffer, Buffer.from([0xff, 0xd8, 0xff]));
      break;
    case 'image/png':
      valid = hasPrefix(buffer, PNG_SIGNATURE);
      break;
    case 'image/webp':
      valid = buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' &&
        buffer.toString('ascii', 8, 12) === 'WEBP';
      break;
    case 'image/gif':
      valid = buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6));
      break;
    case 'text/plain':
    case 'text/csv':
      valid = isValidUtf8Text(buffer);
      break;
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
      valid = hasPrefix(buffer, Buffer.from([0x50, 0x4b, 0x03, 0x04])) &&
        hasOfficePackageEntries(buffer, 'word/document.xml');
      break;
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      valid = hasPrefix(buffer, Buffer.from([0x50, 0x4b, 0x03, 0x04])) &&
        hasOfficePackageEntries(buffer, 'xl/workbook.xml');
      break;
    default:
      throw new Error('File type is not supported by the content verifier');
  }

  if (!valid) throw new Error('File content does not match the declared file type');

  return {
    valid: true,
    sizeBytes: buffer.length,
    checksumSha256: crypto.createHash('sha256').update(buffer).digest('hex')
  };
}

module.exports = { verifyFileBuffer, hasOfficePackageEntries };
