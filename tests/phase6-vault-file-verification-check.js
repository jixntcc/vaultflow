'use strict';

const assert = require('assert');
const crypto = require('crypto');
const { verifyFileBuffer } = require('../lib/storage/file-verification');

function run() {
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF', 'utf8');
  const pdfResult = verifyFileBuffer(pdf, 'application/pdf');
  assert.strictEqual(pdfResult.valid, true);
  assert.strictEqual(pdfResult.sizeBytes, pdf.length);
  assert.strictEqual(pdfResult.checksumSha256, crypto.createHash('sha256').update(pdf).digest('hex'));

  const png = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00]);
  assert.strictEqual(verifyFileBuffer(png, 'image/png').valid, true);
  assert.strictEqual(verifyFileBuffer(Buffer.from('plain UTF-8 text'), 'text/plain').valid, true);
  assert.strictEqual(verifyFileBuffer(Buffer.from('a,b\n1,2\n'), 'text/csv').valid, true);

  assert.throws(() => verifyFileBuffer(Buffer.from('<html>not a pdf</html>'), 'application/pdf'));
  assert.throws(() => verifyFileBuffer(Buffer.from('not a png'), 'image/png'));
  assert.throws(() => verifyFileBuffer(Buffer.from([0xff,0xfe,0x00,0x00]), 'text/plain'));
  assert.throws(() => verifyFileBuffer(Buffer.alloc(0), 'text/plain'));
  assert.throws(() => verifyFileBuffer(Buffer.from('anything'), 'application/x-msdownload'));

  console.log('VaultFlow file content verification checks: PASS');
}

try {
  run();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
