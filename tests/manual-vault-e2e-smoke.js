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

const JWT_ISSUER = process.env.JWT_ISSUER || 'vaultflow';
const JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'vaultflow-web';
const PDF_BYTES = Buffer.from(
  '%PDF-1.4\n% VaultFlow controlled end-to-end upload test\n' +
  '1 0 obj\n<< /Type /Catalog >>\nendobj\n' +
  'trailer\n<< /Root 1 0 R >>\n%%EOF\n',
  'utf8'
);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function makeResponse() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

async function invokeApi({ method, url, token, body }) {
  const req = {
    method,
    url,
    headers: { authorization: 'Bearer ' + token },
    body
  };
  const res = makeResponse();
  await handler(req, res);
  return { status: res.statusCode, body: res.body };
}

async function main() {
  const required = ['MONGODB_URI', 'JWT_SECRET', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME', 'R2_ENDPOINT'];
  const missing = required.filter(key => !process.env[key] || !process.env[key].trim());
  assert(missing.length === 0, 'Missing required environment variables: ' + missing.join(', '));

  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    maxPoolSize: 5,
    minPoolSize: 0,
    bufferCommands: false
  });

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let identifier = '';
  try {
    identifier = (await rl.question('Enter your VaultFlow username or email (used only to select your account): '))
      .trim();
  } finally {
    rl.close();
  }
  assert(identifier && identifier.length <= 320, 'A valid username or email is required.');

  const user = await mongoose.connection.db.collection('users').findOne(
    {
      $or: [
        { username: identifier },
        { email: identifier.toLowerCase() }
      ]
    },
    { projection: { _id: 1, username: 1, sessionVersion: 1 } }
  );
  assert(user, 'No VaultFlow account matched that username or email in the connected database. No test upload was started.');

  const userId = user._id;
  const token = jwt.sign(
    {
      sub: String(userId),
      userId: String(userId),
      username: user.username,
      sessionVersion: Number(user.sessionVersion || 0)
    },
    process.env.JWT_SECRET,
    {
      expiresIn: '5m',
      algorithm: 'HS256',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      jwtid: crypto.randomUUID()
    }
  );

  const usageBefore = await VaultUsage.findOne({ userId }).lean();
  const fileName = 'vaultflow-e2e-test-' + Date.now() + '.pdf';
  let fileId = null;
  let testPassed = false;
  let cleanupPassed = true;

  try {
    console.log('1/6 Initializing a small test PDF upload...');
    const initialized = await invokeApi({
      method: 'POST',
      url: '/api/vault/uploads',
      token,
      body: { originalName: fileName, mimeType: 'application/pdf', sizeBytes: PDF_BYTES.length }
    });
    assert(initialized.status === 201, 'Upload initialization failed (HTTP ' + initialized.status + '): ' + (initialized.body?.error || 'No error details'));
    fileId = initialized.body?.fileId;
    const putUrl = initialized.body?.upload?.url;
    const putHeaders = initialized.body?.upload?.headers || {};
    assert(fileId && putUrl, 'Initialization response did not include a file ID and upload URL.');
    const pending = await VaultFile.findOne({ _id: fileId, userId }).lean();
    assert(pending, 'The pending upload record was not created.');
    console.log('   PASS — pending upload record created.');

    console.log('2/6 Uploading the PDF directly to R2 staging...');
    const putResponse = await fetch(putUrl, {
      method: 'PUT',
      headers: putHeaders,
      body: PDF_BYTES
    });
    assert(putResponse.ok, 'R2 staging upload failed (HTTP ' + putResponse.status + ').');
    console.log('   PASS — R2 accepted the test PDF.');

    console.log('3/6 Completing upload and verifying content...');
    const completed = await invokeApi({
      method: 'POST',
      url: '/api/vault/uploads/' + fileId + '/complete',
      token
    });
    assert(completed.status === 200, 'Upload completion failed (HTTP ' + completed.status + '): ' + (completed.body?.error || 'No error details'));
    assert(completed.body?.status === 'available', 'Expected available status, received ' + (completed.body?.status || 'unknown') + '.');
    console.log('   PASS — content verified and status is available.');

    console.log('4/6 Checking the authenticated file manager...');
    const listing = await invokeApi({
      method: 'GET',
      url: '/api/vault/files?limit=100&page=1',
      token
    });
    assert(listing.status === 200, 'File manager failed (HTTP ' + listing.status + ').');
    const listed = (listing.body?.files || []).find(item => item.id === String(fileId));
    assert(listed && listed.status === 'available', 'Uploaded test file was not visible as available in the file manager.');
    console.log('   PASS — test PDF appears in the file manager.');

    console.log('5/6 Downloading and comparing the stored bytes...');
    const download = await invokeApi({
      method: 'GET',
      url: '/api/vault/files/' + fileId + '/download',
      token
    });
    assert(download.status === 200 && download.body?.downloadUrl, 'Download URL request failed (HTTP ' + download.status + ').');
    const downloadedResponse = await fetch(download.body.downloadUrl);
    assert(downloadedResponse.ok, 'R2 download failed (HTTP ' + downloadedResponse.status + ').');
    const downloadedBytes = Buffer.from(await downloadedResponse.arrayBuffer());
    const expectedHash = crypto.createHash('sha256').update(PDF_BYTES).digest('hex');
    const actualHash = crypto.createHash('sha256').update(downloadedBytes).digest('hex');
    assert(actualHash === expectedHash, 'Downloaded bytes do not match the uploaded PDF.');
    console.log('   PASS — downloaded bytes exactly match the uploaded PDF.');

    testPassed = true;
    console.log('6/6 Preparing cleanup of the temporary test file...');
  } finally {
    if (fileId) {
      const currentFile = await VaultFile.findOne({ _id: fileId, userId }).lean().catch(() => null);
      if (currentFile) {
        const objectKeys = [currentFile.uploadObjectKey, currentFile.objectKey].filter(Boolean);
        for (const key of objectKeys) {
          try {
            await deleteR2Object(key);
          } catch (error) {
            cleanupPassed = false;
            console.error('Cleanup warning: an R2 object could not be deleted. Error type:', error.name || 'Unknown');
          }
        }

        if (cleanupPassed) {
          try {
            if (['available', 'quarantined'].includes(currentFile.status)) {
              const result = await VaultUsage.updateOne(
                { userId, usedBytes: { $gte: currentFile.sizeBytes } },
                { $inc: { usedBytes: -currentFile.sizeBytes } }
              );
              assert(result.modifiedCount === 1, 'Could not reverse the test upload usage increment safely.');
            } else if (currentFile.status === 'pending_upload') {
              const result = await VaultUsage.updateOne(
                { userId, reservedBytes: { $gte: currentFile.sizeBytes } },
                { $inc: { reservedBytes: -currentFile.sizeBytes } }
              );
              assert(result.modifiedCount === 1, 'Could not release the test upload reservation safely.');
            }
            await VaultFile.deleteOne({ _id: fileId, userId });

            if (!usageBefore) {
              await VaultUsage.deleteOne({ userId, usedBytes: 0, reservedBytes: 0 });
            }
            console.log('   PASS — temporary R2 objects, file record, and test quota usage cleaned up.');
          } catch (error) {
            cleanupPassed = false;
            console.error('Cleanup warning:', error.message);
            console.error('The test file record was retained for safe manual recovery. Test file ID:', String(fileId));
          }
        } else {
          console.error('Cleanup incomplete. The file record was retained for recovery. Test file ID:', String(fileId));
        }
      }
    }
  }

  if (!testPassed) throw new Error('End-to-end upload test did not complete successfully.');
  if (!cleanupPassed) throw new Error('Upload flow passed, but cleanup needs attention.');
  console.log('VAULTFLOW END-TO-END UPLOAD TEST: ALL CHECKS PASSED');
  console.log('Temporary test data cleanup: PASS');
}

main()
  .catch(error => {
    console.error('VAULTFLOW END-TO-END UPLOAD TEST: FAILED');
    console.error(error.message || 'Unknown error');
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect().catch(() => {});
    }
  });
