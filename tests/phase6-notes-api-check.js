'use strict';
const assert = require('assert');
const notes = require('../api/notes');

assert.strictEqual(notes.routeOf('/api/notes'), 'collection');
assert.deepStrictEqual(notes.routeOf('/api/notes/0123456789abcdef01234567'), { id: '0123456789abcdef01234567' });
assert.strictEqual(notes.routeOf('/api/notes/not-an-id'), null);
assert.strictEqual(notes.normalizeText('  My note  ', 'title', 160, true), 'My note');
assert.throws(() => notes.normalizeText('   ', 'title', 160, true), e => e.status === 400);
assert.throws(() => notes.normalizeText('x'.repeat(161), 'title', 160, true), e => e.status === 400);
assert.strictEqual(notes.normalizeContent('  first line\nsecond line  '), '  first line\nsecond line  ');
assert.throws(() => notes.normalizeContent('x'.repeat(100001)), e => e.status === 400);
assert.deepStrictEqual(notes.normalizeTags([' Tax ', 'tax', 'Home']), ['tax', 'home']);
assert.strictEqual(notes.normalizeNoteColor('blue'), 'blue');
assert.strictEqual(notes.normalizeNoteColor(undefined), 'default');
assert.throws(() => notes.normalizeNoteColor('neon'), e => e.status === 400);
assert.throws(() => notes.normalizeTags('not-array'), e => e.status === 400);
assert.deepStrictEqual(notes.normalizeAttachmentIds(['0123456789abcdef01234567']), ['0123456789abcdef01234567']);
assert.throws(() => notes.normalizeAttachmentIds(['bad-id']), e => e.status === 400);
assert.strictEqual(notes.MAX_CONTENT_LENGTH, 100000);
assert.strictEqual(notes.MAX_ATTACHMENTS, 20);

const fs = require('fs');
const path = require('path');
const source = fs.readFileSync(path.join(__dirname, '..', 'api', 'notes.js'), 'utf8');
for (const required of [
  "userId: user._id",
  "status: 'available'",
  "Note.createIndexes()",
  "status: 'trashed'",
  "MAX_ATTACHMENTS",
  "normalizeContent(body.content)"
]) assert.ok(source.includes(required), 'Missing notes security contract: ' + required);
const vaultSource = fs.readFileSync(path.join(__dirname, '..', 'api', 'vault.js'), 'utf8');
assert.ok(vaultSource.includes('createPresignedInlineGetUrl'), 'Image previews must use the inline-only signer');
assert.ok(vaultSource.includes("url.searchParams.get('preview') === 'true'"), 'Preview mode must be explicit');
assert.ok(vaultSource.includes("status: 'available'"), 'Preview access must be restricted to available files');
assert.ok(vaultSource.includes("/^image\\/(jpeg|png|webp|gif)$/"), 'Only supported raster images may be previewed');
const storageSource = fs.readFileSync(path.join(__dirname, '..', 'lib', 'storage', 'r2.js'), 'utf8');
assert.ok(storageSource.includes("ResponseContentDisposition: 'inline'"), 'Image preview URLs must use inline disposition');
assert.ok(storageSource.includes('createPresignedInlineGetUrl,'), 'Inline preview signer must be exported');
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
assert.ok(vercel.routes.some(item => item.src === '/api/notes(?:/.*)?' && item.dest === '/api/notes.js'));
console.log('VaultFlow OS4.1E Notes API contract checks: PASS');

assert.ok(source.includes("url.searchParams.get('permanent') === 'true'"), 'Permanent deletion must require the explicit permanent query');
assert.ok(source.includes("status: 'trashed'"), 'Permanent deletion must be restricted to trashed notes');
assert.ok(source.includes("attachmentsPreserved: true"), 'Permanent deletion must confirm attachments are preserved');
