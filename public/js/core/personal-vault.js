/* OS4.1D-3 — Personal Vault file-manager UI.
 * Uses authenticated same-origin APIs only. Never exposes storage object keys.
 */
(function () {
  'use strict';

  const state = { folderId: null, folderName: null, path: [], page: 1, pages: 0, total: 0, loaded: false, loading: false, folderChoices: [] };
  const PAGE_SIZE = 25;
  const GIB = 1024 * 1024 * 1024;
  let requestVersion = 0;

  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const formatBytes = value => {
    const n = Math.max(0, Number(value) || 0);
    if (n < 1024) return n + ' B';
    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let size = n / 1024, i = 0;
    while (size >= 1024 && i < units.length - 1) { size /= 1024; i++; }
    return size.toFixed(size >= 10 ? 1 : 2) + ' ' + units[i];
  };
  const token = () => localStorage.getItem('vf_token');

  async function api(path, options = {}) {
    const authToken = token();
    if (!authToken) throw new Error('Your session is missing. Please sign in again.');
    const headers = { Authorization: 'Bearer ' + authToken, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
    const response = await fetch(path, { ...options, headers, cache: 'no-store' });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error(data.error || ('Request failed (' + response.status + ')'));
    return data;
  }

  function feedback(message, isError = false) {
    const el = $('pvFeedback');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('is-error', Boolean(isError));
  }

  async function loadUsage(version) {
    const usage = await api('/api/vault/usage');
    if (version !== requestVersion) return;
    const quota = Number(usage.quotaBytes) || 0;
    const used = Number(usage.usedBytes) || 0;
    const reserved = Number(usage.reservedBytes) || 0;
    const available = Number(usage.availableBytes) || 0;
    const percent = quota > 0 ? Math.min(100, ((used + reserved) / quota) * 100) : 0;
    $('pvStorageHeadline').textContent = formatBytes(used) + ' used of ' + formatBytes(quota);
    $('pvStorageDetail').textContent = formatBytes(available) + ' available' + (reserved ? ' • ' + formatBytes(reserved) + ' reserved for uploads' : '');
    $('pvStorageProgressFill').style.width = percent.toFixed(2) + '%';
    $('pvStorageProgress').setAttribute('aria-valuenow', String(Math.round(percent)));
  }

  function renderBreadcrumbs() {
    const crumbs = [{ id: null, name: 'All files' }, ...state.path];
    $('pvBreadcrumbs').innerHTML = crumbs.map((item, index) => {
      const label = escapeHtml(item.name);
      return index === crumbs.length - 1
        ? '<span aria-current="page">' + label + '</span>'
        : '<button type="button" data-pv-crumb="' + index + '">' + label + '</button><span aria-hidden="true">›</span>';
    }).join('');
    $('pvCurrentFolderLabel').textContent = state.folderName ? 'Inside ' + state.folderName : 'Your uploaded documents and media';
  }

  async function collectFolderChoices(parentId = null, depth = 0, prefix = '') {
    if (depth > 5) return [];
    const query = parentId ? '?parentId=' + encodeURIComponent(parentId) : '';
    const data = await api('/api/vault/folders' + query);
    const folders = Array.isArray(data.folders) ? data.folders : [];
    const choices = [];
    for (const folder of folders) {
      const label = prefix + folder.name;
      choices.push({ id: String(folder._id), label });
      choices.push(...await collectFolderChoices(String(folder._id), depth + 1, label + ' / '));
    }
    return choices;
  }

  async function loadFolders(version) {
    const query = state.folderId ? '?parentId=' + encodeURIComponent(state.folderId) : '';
    const data = await api('/api/vault/folders' + query);
    if (version !== requestVersion) return;
    const folders = Array.isArray(data.folders) ? data.folders : [];
    state.folderChoices = await collectFolderChoices();
    if (version !== requestVersion) return;
    $('pvFolderList').innerHTML = folders.length ? folders.map(folder => `
      <div class="pv-folder-row">
        <button class="pv-folder-open" type="button" data-pv-open-folder="${escapeHtml(folder._id)}" data-pv-folder-name="${escapeHtml(folder.name)}"><span aria-hidden="true">📁</span><span>${escapeHtml(folder.name)}</span></button>
        <button class="pv-folder-rename" type="button" data-pv-rename-folder="${escapeHtml(folder._id)}" data-pv-folder-name="${escapeHtml(folder.name)}" aria-label="Rename ${escapeHtml(folder.name)}" title="Rename folder">Rename</button>
        <button class="pv-folder-delete" type="button" data-pv-delete-folder="${escapeHtml(folder._id)}" data-pv-folder-name="${escapeHtml(folder.name)}" title="Delete empty folder">Delete</button>
      </div>`).join('') : '<div class="pv-empty-mini"><span>📂</span><strong>No folders here</strong><small>Create a folder to organise your files.</small></div>';
  }

  async function loadFiles(version) {
    const params = new URLSearchParams({ page: String(state.page), limit: String(PAGE_SIZE) });
    if (state.folderId) params.set('folderId', state.folderId);
    const data = await api('/api/vault/files?' + params.toString());
    if (version !== requestVersion) return;
    const files = Array.isArray(data.files) ? data.files : [];
    const pagination = data.pagination || {};
    state.total = Number(pagination.total) || 0;
    state.pages = Number(pagination.pages) || 0;
    $('pvFileCount').textContent = state.total + (state.total === 1 ? ' file' : ' files');
    const folderOptions = '<option value="">All files (root)</option>' + state.folderChoices.map(folder => '<option value="' + escapeHtml(folder.id) + '">' + escapeHtml(folder.label) + '</option>').join('');
    $('pvFileList').innerHTML = files.length ? files.map(file => `
      <div class="pv-file-row" data-pv-file-row="${escapeHtml(file.id)}" data-pv-mime="${escapeHtml(file.mimeType || '')}">
        <span class="pv-file-icon" aria-hidden="true">${file.mimeType === 'application/pdf' ? '📕' : (String(file.mimeType || '').startsWith('image/') ? '🖼️' : '📄')}</span>
        <button class="pv-file-open" type="button" data-pv-open-file="${escapeHtml(file.id)}" aria-label="Open ${escapeHtml(file.name)}"><span class="pv-file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}<small>${escapeHtml(file.extension || file.mimeType || 'File')} • ${formatBytes(file.sizeBytes)}</small></span></button>
        <span class="pv-file-date">${file.createdAt ? new Date(file.createdAt).toLocaleDateString() : ''}</span>
        <label class="pv-file-move-label">Move to <select data-pv-move-file="${escapeHtml(file.id)}" aria-label="Move ${escapeHtml(file.name)} to folder"><option value="">All files (root)</option>${state.folderChoices.map(folder => '<option value="' + escapeHtml(folder.id) + '"' + (String(file.folderId || '') === folder.id ? ' selected' : '') + '>' + escapeHtml(folder.label) + '</option>').join('')}</select></label>
      </div>`).join('') : '<div class="pv-empty-state"><div class="pv-empty-art" aria-hidden="true">📄</div><h3>No available files yet</h3><p>Files will appear here after a secure upload has completed verification. Quarantined files are intentionally hidden.</p></div>';
    const paginationEl = $('pvPagination');
    paginationEl.hidden = state.pages <= 1;
    $('pvPageLabel').textContent = state.pages ? 'Page ' + state.page + ' of ' + state.pages : '';
    $('pvPrevPage').disabled = state.page <= 1;
    $('pvNextPage').disabled = state.page >= state.pages;
  }

  async function load() {
    const root = $('personalVaultPage');
    if (!root || state.loading) return;
    state.loading = true;
    const version = ++requestVersion;
    feedback('');
    $('pvFolderList').innerHTML = '<p class="pv-loading">Loading folders…</p>';
    $('pvFileList').innerHTML = '<p class="pv-loading">Loading files…</p>';
    renderBreadcrumbs();
    try {
      await Promise.all([loadUsage(version), loadFolders(version), loadFiles(version)]);
      if (version === requestVersion) { state.loaded = true; }
    } catch (error) {
      if (version === requestVersion) {
        $('pvFolderList').innerHTML = '<p class="pv-error">Unable to load folders.</p>';
        $('pvFileList').innerHTML = '<div class="pv-empty-state"><h3>Vault could not be loaded</h3><p>' + escapeHtml(error.message) + '</p><button class="btn btn-secondary" type="button" data-pv-retry>Try again</button></div>';
        $('pvFileCount').textContent = 'Unavailable';
        feedback(error.message, true);
      }
    } finally {
      if (version === requestVersion) state.loading = false;
    }
  }

  async function createFolder() {
    const name = window.prompt('Enter a name for the new folder:');
    if (name === null) return;
    if (!name.trim()) { feedback('Enter a folder name.', true); return; }
    try {
      await api('/api/vault/folders', { method: 'POST', body: JSON.stringify({ name: name.trim(), parentId: state.folderId }) });
      feedback('Folder created.');
      await load();
    } catch (error) { feedback(error.message, true); }
  }

  async function deleteFolder(id, name) {
    if (!window.confirm('Delete the empty folder "' + name + '"? Folders containing files, notes, or subfolders cannot be deleted.')) return;
    try {
      await api('/api/vault/folders/' + encodeURIComponent(id), { method: 'DELETE' });
      feedback('Folder deleted.');
      await load();
    } catch (error) { feedback(error.message, true); }
  }

  async function moveFile(id, folderId) {
    try {
      await api('/api/vault/files/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ folderId: folderId || null }) });
      feedback('File moved.');
      await load();
    } catch (error) { feedback(error.message, true); await load(); }
  }

  async function openFile(id) {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const row = $('pvFileList').querySelector('[data-pv-file-row="' + id + '"]');
      const name = row?.querySelector('.pv-file-name')?.textContent?.trim() || 'Vault file';
      const mime = row?.dataset.pvMime || '';
      const inline = /^image\/(jpeg|png|webp|gif)$/.test(mime) || ['application/pdf', 'text/plain', 'text/csv'].includes(mime);
      const file = await api('/api/vault/files/' + encodeURIComponent(id) + '/download' + (inline ? '?preview=true' : ''));
      const url = file.previewUrl || file.downloadUrl;
      if (!url) throw new Error('The file link could not be created.');
      if (tab) tab.location.href = url;
      else { const link = document.createElement('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.click(); }
    } catch (error) { if (tab) tab.close(); feedback(error.message, true); }
  }

  async function renameFolder(id, currentName) {
    const name = window.prompt('Rename folder:', currentName || '');
    if (name === null || name.trim() === (currentName || '')) return;
    if (!name.trim()) { feedback('Enter a folder name.', true); return; }
    try {
      await api('/api/vault/folders/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) });
      feedback('Folder renamed.');
      await load();
    } catch (error) { feedback(error.message, true); }
  }

  function navigateToFolder(id, name) {
    state.path.push({ id, name });
    state.folderId = id;
    state.folderName = name;
    state.page = 1;
    load();
  }

  function navigateToCrumb(index) {
    if (index < 0) return;
    if (index === 0) {
      state.path = [];
      state.folderId = null;
      state.folderName = null;
    } else {
      state.path = state.path.slice(0, index);
      const current = state.path[state.path.length - 1];
      state.folderId = current.id;
      state.folderName = current.name;
    }
    state.page = 1;
    load();
  }


  const MAX_FILE_BYTES = 50 * 1024 * 1024;
  const MIME_BY_EXTENSION = Object.freeze({
    pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    txt: 'text/plain', csv: 'text/csv',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });

  function uploadStatus(name, message, statusClass) {
    const queue = $('pvUploadQueue');
    if (!queue) return null;
    const row = document.createElement('div');
    row.className = 'pv-upload-item';
    const copy = document.createElement('div');
    copy.className = 'pv-upload-item-copy';
    const title = document.createElement('strong');
    title.textContent = name;
    const detail = document.createElement('span');
    detail.textContent = message;
    copy.append(title, detail);
    const status = document.createElement('span');
    status.className = 'pv-upload-item-status' + (statusClass ? ' ' + statusClass : '');
    status.textContent = statusClass === 'is-error' ? 'Failed' : 'Preparing';
    const track = document.createElement('div');
    track.className = 'pv-upload-track';
    const fill = document.createElement('span');
    track.append(fill);
    row.append(copy, status, track);
    queue.append(row);
    return {
      update(messageText, percent, label, error) {
        detail.textContent = messageText;
        status.textContent = label;
        status.classList.toggle('is-error', Boolean(error));
        status.classList.toggle('is-success', label === 'Complete');
        fill.style.width = Math.max(0, Math.min(100, percent || 0)) + '%';
      }
    };
  }

  function putFileToStorage(url, headers, file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url, true);
      Object.entries(headers || {}).forEach(([key, value]) => xhr.setRequestHeader(key, value));
      xhr.upload.addEventListener('progress', event => {
        if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
      });
      xhr.addEventListener('load', () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error('Storage upload failed (' + xhr.status + '). Check the bucket CORS settings and try again.'));
      });
      xhr.addEventListener('error', () => reject(new Error('Could not reach private storage. Check your connection and bucket CORS settings.')));
      xhr.addEventListener('abort', () => reject(new Error('Upload was cancelled.')));
      xhr.send(file);
    });
  }

  async function uploadOneFile(file) {
    const extension = String(file.name.split('.').pop() || '').toLowerCase();
    const mimeType = MIME_BY_EXTENSION[extension] || '';
    if (!mimeType) {
      throw new Error('This file type is not supported. Choose PDF, JPG, PNG, WebP, GIF, TXT, CSV, DOCX, or XLSX.');
    }
    if (!file.size) throw new Error('Empty files cannot be uploaded.');
    if (file.size > MAX_FILE_BYTES) throw new Error('File is larger than the 50 MiB limit.');
    const initialized = await api('/api/vault/uploads', {
      method: 'POST',
      body: JSON.stringify({ originalName: file.name, mimeType, sizeBytes: file.size, folderId: state.folderId })
    });
    if (!initialized.upload || !initialized.upload.url || initialized.upload.method !== 'PUT') {
      throw new Error('The server did not return a valid upload destination.');
    }
    await putFileToStorage(initialized.upload.url, initialized.upload.headers, file, percent => {
      const item = $('pvUploadQueue')?.lastElementChild;
      if (item) {
        const detail = item.querySelector('.pv-upload-item-copy span');
        const fill = item.querySelector('.pv-upload-track span');
        if (detail) detail.textContent = 'Uploading… ' + percent + '%';
        if (fill) fill.style.width = percent + '%';
      }
    });
    await api('/api/vault/uploads/' + encodeURIComponent(initialized.fileId) + '/complete', { method: 'POST' });
  }

  async function chooseFiles() {
    const picker = $('pvFileInput');
    if (!picker) return;
    picker.click();
  }

  async function handleSelectedFiles() {
    const picker = $('pvFileInput');
    const files = Array.from(picker?.files || []);
    if (!files.length) return;
    $('pvUploadPanel').hidden = false;
    $('pvUploadQueue').replaceChildren();
    $('pvUploadButton').disabled = true;
    $('pvUploadButton').textContent = 'Uploading…';
    let completed = 0;
    let failed = 0;
    try {
      for (const file of files) {
        const item = uploadStatus(file.name, 'Preparing secure upload…');
        try {
          item.update('Preparing secure upload…', 0, 'Preparing', false);
          await uploadOneFile(file);
          item.update('Verified and saved to your vault.', 100, 'Complete', false);
          completed++;
        } catch (error) {
          item.update(error.message || 'Upload failed.', 0, 'Failed', true);
          failed++;
        }
      }
      await load();
      feedback(completed + ' file(s) uploaded and verified' + (failed ? '; ' + failed + ' failed.' : '.'), failed > 0);
    } catch (error) {
      feedback(error.message, true);
    } finally {
      $('pvUploadButton').disabled = false;
      $('pvUploadButton').textContent = '＋ Upload files';
      if (picker) picker.value = '';
    }
  }

  function init() {
    const root = $('personalVaultPage');
    if (!root || root.dataset.pvBound === '1') return;
    root.dataset.pvBound = '1';
    $('pvNewFolderButton').addEventListener('click', createFolder);
    $('pvUploadButton').addEventListener('click', chooseFiles);
    $('pvFileInput').addEventListener('change', handleSelectedFiles);
    $('pvUploadDismiss').addEventListener('click', () => { $('pvUploadPanel').hidden = true; $('pvUploadQueue').replaceChildren(); });
    root.addEventListener('click', event => {
      const open = event.target.closest('[data-pv-open-folder]');
      if (open) return navigateToFolder(open.dataset.pvOpenFolder, open.dataset.pvFolderName);
      const rename = event.target.closest('[data-pv-rename-folder]');
      if (rename) return renameFolder(rename.dataset.pvRenameFolder, rename.dataset.pvFolderName);
      const removeFolder = event.target.closest('[data-pv-delete-folder]');
      if (removeFolder) return deleteFolder(removeFolder.dataset.pvDeleteFolder, removeFolder.dataset.pvFolderName);
      const openFileButton = event.target.closest('[data-pv-open-file]');
      if (openFileButton) return openFile(openFileButton.dataset.pvOpenFile);
      const crumb = event.target.closest('[data-pv-crumb]');
      if (crumb) return navigateToCrumb(Number(crumb.dataset.pvCrumb));
      if (event.target.closest('[data-pv-root]')) return navigateToCrumb(0);
      if (event.target.closest('[data-pv-retry]')) return load();
    });
    $('pvFileList').addEventListener('change', event => { const select = event.target.closest('[data-pv-move-file]'); if (select) moveFile(select.dataset.pvMoveFile, select.value); });
    $('pvPrevPage').addEventListener('click', () => { if (state.page > 1) { state.page--; load(); } });
    $('pvNextPage').addEventListener('click', () => { if (state.page < state.pages) { state.page++; load(); } });
  }

  window.PersonalVault = Object.freeze({ load });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
