'use strict';

require('dotenv').config();
const crypto = require('node:crypto');
const dns = require('node:dns');
const readline = require('node:readline/promises');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
dns.setServers(['8.8.8.8', '1.1.1.1']);

const handler = require('../api/vault');
const VaultFile = require('../models/vault-file');
const VaultUsage = require('../models/vault-usage');
const { deleteR2Object } = require('../lib/storage/r2');
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const PDF = Buffer.from('%PDF-1.4\n% controlled test\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
const WRONG_CONTENT = Buffer.from('This is plain text, not a PDF.');

function assert(ok, message) { if (!ok) throw new Error(message); }
function response() {
  return { statusCode: 200, headers: {}, body: null,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(n) { this.statusCode = n; return this; },
    json(v) { this.body = v; return this; } };
}
async function call(method, url, token, body) {
  const res = response();
  await handler({ method, url, headers: { authorization: 'Bearer ' + token }, body }, res);
  return { status: res.statusCode, body: res.body };
}
function tokenFor(user) {
  return jwt.sign({
    sub: String(user._id), userId: String(user._id), username: user.username,
    sessionVersion: Number(user.sessionVersion || 0)
  }, process.env.JWT_SECRET, {
    expiresIn: '5m', algorithm: 'HS256',
    issuer: process.env.JWT_ISSUER || 'vaultflow',
    audience: process.env.JWT_AUDIENCE || 'vaultflow-web',
    jwtid: crypto.randomUUID()
  });
}
async function init(token, name, sizeBytes) {
  return call('POST', '/api/vault/uploads', token, {
    originalName: name, mimeType: 'application/pdf', sizeBytes
  });
}
async function cleanupRecord(userId, fileId) {
  if (!fileId) return;
  const file = await VaultFile.findOne({ _id: fileId, userId }).lean();
  if (!file) return;
  let objectsDeleted = true;
  for (const key of [file.uploadObjectKey, file.objectKey].filter(Boolean)) {
    try { await deleteR2Object(key); }
    catch (e) {
      if (!['NoSuchKey', 'NotFound'].includes(e.name)) {
        objectsDeleted = false;
        console.error('R2 cleanup warning; error type:', e.name || 'Unknown');
      }
    }
  }
  if (!objectsDeleted) throw new Error('Could not safely delete test R2 objects; retained database record ' + fileId);
  if (file.status === 'pending_upload') {
    const r = await VaultUsage.updateOne(
      { userId, reservedBytes: { $gte: file.sizeBytes } },
      { $inc: { reservedBytes: -file.sizeBytes } }
    );
    assert(r.modifiedCount === 1, 'Could not release pending test reservation.');
  } else if (['available', 'quarantined'].includes(file.status)) {
    const r = await VaultUsage.updateOne(
      { userId, usedBytes: { $gte: file.sizeBytes } },
      { $inc: { usedBytes: -file.sizeBytes } }
    );
    assert(r.modifiedCount === 1, 'Could not reverse test used quota.');
  }
  await VaultFile.deleteOne({ _id: fileId, userId });
}
async function main() {
  const required = ['MONGODB_URI','JWT_SECRET','R2_ACCOUNT_ID','R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_BUCKET_NAME','R2_ENDPOINT'];
  assert(required.every(k => process.env[k] && process.env[k].trim()), 'Missing required environment configuration.');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, maxPoolSize: 5 });

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let identifier;
  try { identifier = (await rl.question('VaultFlow username or email: ')).trim(); }
  finally { rl.close(); }
  const users = mongoose.connection.db.collection('users');
  const user = await users.findOne({ $or: [{ username: identifier }, { email: identifier.toLowerCase() }] },
    { projection: { _id: 1, username: 1, sessionVersion: 1 } });
  assert(user, 'Account not found in connected database. No security tests started.');
  const ownToken = tokenFor(user);
  const otherUser = await users.findOne({ _id: { $ne: user._id } },
    { projection: { _id: 1, username: 1, sessionVersion: 1 } });
  const otherToken = otherUser ? tokenFor(otherUser) : null;
  const records = [];
  try {
    console.log('SECURITY TEST 1/5 — 50 MiB size boundary');
    const exact = await init(ownToken, 'vaultflow-limit-50mib.pdf', MAX_FILE_BYTES);
    assert(exact.status === 201, 'Exactly 50 MiB should be accepted; received HTTP ' + exact.status);
    records.push(String(exact.body.fileId));
    const tooLarge = await init(ownToken, 'vaultflow-over-limit.pdf', MAX_FILE_BYTES + 1);
    assert(tooLarge.status === 413, '50 MiB + 1 byte should be rejected with HTTP 413; received ' + tooLarge.status);
    console.log('   PASS — 50 MiB accepted for initialization; 50 MiB + 1 rejected.');

    console.log('SECURITY TEST 2/5 — invalid file content');
    const bad = await init(ownToken, 'vaultflow-invalid-content.pdf', WRONG_CONTENT.length);
    assert(bad.status === 201, 'Could not initialize invalid-content test.');
    const badId = String(bad.body.fileId); records.push(badId);
    const put = await fetch(bad.body.upload.url, {
      method: 'PUT', headers: bad.body.upload.headers || {}, body: WRONG_CONTENT
    });
    assert(put.ok, 'Could not upload invalid-content test bytes to staging.');
    const rejected = await call('POST', '/api/vault/uploads/' + badId + '/complete', ownToken);
    assert(rejected.status === 422, 'Mismatched PDF content should be rejected with HTTP 422; received ' + rejected.status);
    const failed = await VaultFile.findById(badId).lean();
    assert(failed && failed.status === 'failed', 'Invalid upload was not marked failed.');
    console.log('   PASS — invalid PDF contents rejected and file marked failed.');

    console.log('SECURITY TEST 3/5 — abandoned upload completion');
    const abandoned = await init(ownToken, 'vaultflow-abandoned-upload.pdf', PDF.length);
    assert(abandoned.status === 201, 'Could not initialize abandoned-upload test.');
    const abandonedId = String(abandoned.body.fileId); records.push(abandonedId);
    const noObject = await call('POST', '/api/vault/uploads/' + abandonedId + '/complete', ownToken);
    assert(noObject.status === 409, 'Completing without uploading should return HTTP 409; received ' + noObject.status);
    console.log('   PASS — completion without an R2 object rejected.');

    console.log('SECURITY TEST 4/5 — duplicate completion');
    const valid = await init(ownToken, 'vaultflow-duplicate-complete.pdf', PDF.length);
    assert(valid.status === 201, 'Could not initialize duplicate-completion test.');
    const validId = String(valid.body.fileId); records.push(validId);
    const validPut = await fetch(valid.body.upload.url, {
      method: 'PUT', headers: valid.body.upload.headers || {}, body: PDF
    });
    assert(validPut.ok, 'Could not upload duplicate-completion test PDF.');
    const first = await call('POST', '/api/vault/uploads/' + validId + '/complete', ownToken);
    assert(first.status === 200 && first.body.status === 'available', 'First completion did not succeed.');
    const second = await call('POST', '/api/vault/uploads/' + validId + '/complete', ownToken);
    assert(second.status === 200 && second.body.idempotent === true, 'Duplicate completion was not safely idempotent.');
    const usage = await VaultUsage.findOne({ userId: user._id }).lean();
    assert(usage && usage.usedBytes >= PDF.length, 'Usage ledger missing after completion.');
    console.log('   PASS — repeated completion succeeds idempotently.');

    console.log('SECURITY TEST 5/5 — cross-account file access');
    if (!otherToken) {
      console.log('   SKIPPED — no second VaultFlow account exists in this database.');
    } else {
      const denied = await call('GET', '/api/vault/files/' + validId + '/download', otherToken);
      assert(denied.status === 404, 'Another account should not access this file; received HTTP ' + denied.status);
      console.log('   PASS — second account received HTTP 404 for another user file.');
    }
  } finally {
    for (const id of records.reverse()) {
      await cleanupRecord(user._id, id);
    }
    console.log('Temporary security-test records and quota reservations cleaned up.');
  }
  console.log('VAULTFLOW SECURITY SMOKE TESTS: COMPLETE');
}
main().catch(e => {
  console.error('VAULTFLOW SECURITY SMOKE TESTS: FAILED');
  console.error(e.message || 'Unknown error');
  process.exitCode = 1;
}).finally(async () => {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => {});
});
