/* OS4.1E — Minimal, quick-capture notes workspace */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = { notes: [], files: [], bound: false, loading: false, query: '', saveTimer: null, saveChain: Promise.resolve(), saveVersion: 0, savedVersion: 0, editorId: null, editorBase: null, attachmentsReady: false, pendingAttachmentIds: [], status: 'active', filesLoaded: false, filesPromise: null, previewing: new Set(), previewUrls: new Map() };
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const token = () => localStorage.getItem('vf_token');
  async function api(path, options = {}) {
    const value = token();
    if (!value) throw new Error('Your session is missing. Please sign in again.');
    const headers = { Authorization: 'Bearer ' + value, ...(options.body ? { 'Content-Type':'application/json' } : {}) };
    const response = await fetch(path, { ...options, headers, cache:'no-store' });
    let data = {};
    try { data = await response.json(); } catch (_) {}
    if (!response.ok) throw new Error(data.error || 'Request failed (' + response.status + ')');
    return data;
  }
  function setFeedback(message, error=false) {
    const el=$('pvNoteFeedback'); if (!el) return;
    el.textContent=message; el.classList.toggle('is-error',error);
  }

  async function loadAvailableFiles() {
    if (state.filesLoaded) return;
    if (state.filesPromise) return state.filesPromise;
    state.filesPromise = (async () => {
      try {
        const data = await api('/api/vault/files?limit=100&page=1&allFolders=true');
        state.files = Array.isArray(data.files) ? data.files : [];
        state.filesLoaded = true;
        renderNotes();
      } catch (_) { state.files = []; state.filesLoaded = true; }
    })();
    await state.filesPromise;
  }
  function attachmentMarkup(note) {
    return (note.attachments || []).map(id => {
      const file = state.files.find(item => String(item.id) === String(id));
      if (!file) return '<span class="pv-note-attachment-chip" title="Attached file">📎 Attached file</span>';
      const image = /^image\/(jpeg|png|webp|gif)$/.test(file.mimeType || '');
      return image
        ? '<span class="pv-note-attachment-preview"><img loading="lazy" alt="' + esc(file.name) + '" data-pv-attachment-preview="' + esc(file.id) + '"' + ((state.previewUrls.get(String(file.id))?.expiresAt > Date.now() + 5000) ? ' src="' + esc(state.previewUrls.get(String(file.id)).url) + '"' : '') + '><small>' + esc(file.name) + '</small></span>'
        : '<span class="pv-note-attachment-chip" title="' + esc(file.name) + '">📎 ' + esc(file.name) + '</span>';
    }).join('');
  }
  async function hydrateAttachmentPreviews() {
    const images = [...document.querySelectorAll('#pvNotesList [data-pv-attachment-preview]')];
    for (const image of images) {
      const id = image.dataset.pvAttachmentPreview;
      if (!id) continue;
      const cached = state.previewUrls.get(id);
      if (cached && cached.expiresAt > Date.now() + 5000) { image.src = cached.url; continue; }
      if (state.previewing.has(id)) continue;
      state.previewing.add(id);
      try {
        const result = await api('/api/vault/files/' + encodeURIComponent(id) + '/download?preview=true');
        state.previewUrls.set(id, { url: result.previewUrl, expiresAt: Date.now() + 55000 });
        document.querySelectorAll('#pvNotesList [data-pv-attachment-preview="' + id + '"]').forEach(node => { node.src = result.previewUrl; });
        image.addEventListener('error', () => { image.closest('.pv-note-attachment-preview')?.classList.add('is-unavailable'); }, { once: true });
      } catch (_) {
        image.closest('.pv-note-attachment-preview')?.classList.add('is-unavailable');
      } finally { state.previewing.delete(id); }
    }
  }
  async function loadNotes() {
    if (state.loading) return;
    state.loading=true;
    $('pvNotesList').innerHTML='<p class="pv-loading">Loading notes…</p>';
    try {
      const data=await api('/api/notes?status='+encodeURIComponent(state.status)+'&limit=100');
      state.notes=Array.isArray(data.notes)?data.notes:[];
      renderNotes();
      loadAvailableFiles();
    } catch(error) {
      $('pvNotesList').innerHTML='<p class="pv-error">'+esc(error.message)+'</p>';
    } finally { state.loading=false; }
  }
  function renderNotes() {
    const query=state.query.trim().toLowerCase();
    const notes=state.notes.filter(note=>!query || [note.title,note.content,note.category,...(note.tags||[])].join(' ').toLowerCase().includes(query));
    const pinned=state.status==='active'?notes.filter(note=>note.pinned):[], others=state.status==='active'?notes.filter(note=>!note.pinned):notes;
    const card=note=>{
      const id=esc(note.id);
      let actions='';
      if(state.status==='active') actions='<button type="button" data-pv-note-pin="'+id+'">'+(note.pinned?'Unpin':'Pin')+'</button><button type="button" data-pv-note-archive="'+id+'">Archive</button><button type="button" data-pv-note-trash="'+id+'">Trash</button>';
      else if(state.status==='archived') actions='<button type="button" data-pv-note-restore="'+id+'">Unarchive</button><button type="button" data-pv-note-trash="'+id+'">Trash</button>';
      else actions='<button type="button" data-pv-note-restore="'+id+'">Restore</button><button type="button" class="pv-note-danger" data-pv-note-delete="'+id+'">Delete permanently</button>';
      const openAttrs=state.status==='trashed'?'':'data-pv-note-open="'+id+'" tabindex="0" role="button"';
      const color = ['red','orange','yellow','green','blue','purple'].includes(note.color) ? note.color : 'default';
      return '<article class="pv-note-card pv-note-color-'+color+'" '+openAttrs+' aria-label="Note: '+esc(note.title||'Untitled')+'">'+
        '<div class="pv-note-card-top"><span class="pv-note-category">'+esc(note.category||'Personal')+'</span>'+(note.pinned&&state.status==='active'?'<span class="pv-note-pinned">Pinned</span>':'')+'</div>'+
        (note.title?'<h3>'+esc(note.title)+'</h3>':'')+'<p class="pv-note-preview">'+esc(note.content||'')+'</p>'+
        ((note.attachments||[]).length?'<div class="pv-note-attachment-strip">'+attachmentMarkup(note)+'</div>':'')+
        ((note.tags||[]).length?'<div class="pv-note-tags">'+note.tags.map(tag=>'<span>'+esc(tag)+'</span>').join('')+'</div>':'')+
        '<div class="pv-note-card-footer"><small>'+(note.updatedAt?new Date(note.updatedAt).toLocaleDateString():'')+((note.attachments||[]).length?' · '+note.attachments.length+' attachment(s)':'')+'</small><div class="pv-note-actions">'+actions+'</div></div></article>';
    };
    let html='';
    if(pinned.length) html+='<div class="pv-note-group-label">Pinned</div><div class="pv-note-grid">'+pinned.map(card).join('')+'</div>';
    if(others.length) html+=(pinned.length?'<div class="pv-note-group-label pv-note-group-spaced">Others</div>':'')+'<div class="pv-note-grid">'+others.map(card).join('')+'</div>';
    if(!notes.length) { const empty=state.status==='archived'?'No archived notes':state.status==='trashed'?'Trash is empty':'Your notes will appear here'; html='<div class="pv-notes-empty"><span>✎</span><strong>'+(query?'No matching notes':empty)+'</strong><small>'+(query?'Try another search term.':state.status==='trashed'?'Deleted notes can be restored or permanently removed.':'Capture an idea, thought or reminder. Keep it simple.')+'</small></div>'; }
    $('pvNotesList').innerHTML=html;
    hydrateAttachmentPreviews();
    $('pvNotesCount').textContent=state.notes.length+' '+state.status+' note'+(state.notes.length===1?'':'s');
    document.querySelectorAll('[data-pv-note-view]').forEach(button=>{const active=button.dataset.pvNoteView===state.status;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  }
  async function loadAttachmentChoices(selected=[]) {
    $('pvNoteAttachmentChoices').innerHTML='<small>Loading your available files…</small>';
    try {
      const data=await api('/api/vault/files?limit=100&page=1&allFolders=true');
      state.files=Array.isArray(data.files)?data.files:[];
      state.attachmentsReady=true;
      $('pvNoteAttachmentChoices').innerHTML=state.files.length ? state.files.map(file=>`
        <label class="pv-attachment-choice"><input type="checkbox" value="${esc(file.id)}" ${selected.includes(String(file.id))?'checked':''}><span>${esc(file.name)}</span><small>${esc(file.mimeType||'File')}</small></label>`).join('') : '<small>No verified files available to attach yet.</small>';
    } catch(error) { state.attachmentsReady=true; $('pvNoteAttachmentChoices').innerHTML='<small class="pv-error">'+esc(error.message)+'</small>'; }
  }
  function notePayload() {
    const content=$('pvNoteContent').value;
    let title=$('pvNoteTitle').value.trim();
    if(!title && !content.trim()) return null;
    if(!title) title=content.trim().split(/\s+/).slice(0,6).join(' ').slice(0,160) || 'Untitled note';
    const attachments=state.attachmentsReady ? [...$('pvNoteAttachmentChoices').querySelectorAll('input[type="checkbox"]:checked')].map(input=>input.value) : state.pendingAttachmentIds;
    return {title,category:$('pvNoteCategory').value.trim()||'Personal',color:$('pvNoteColor').value,tags:$('pvNoteTags').value.split(',').map(tag=>tag.trim()).filter(Boolean),content,attachments};
  }
  function snapshot(payload) { return JSON.stringify(payload); }
  function setSaveState(label,error=false) {
    const el=$('pvNoteSaveStatus'); if(!el) return;
    el.textContent=label; el.classList.toggle('is-error',error);
  }
  function openEditor(note=null) {
    clearTimeout(state.saveTimer);
    $('pvNoteForm').reset();
    state.editorId=note?.id||null;
    state.editorBase=null;
    state.attachmentsReady=false;
    state.pendingAttachmentIds=(note?.attachments||[]).map(String);
    state.saveVersion=0; state.savedVersion=0;
    $('pvNoteId').value=state.editorId||'';
    $('pvNoteEditorTitle').textContent=note?'Edit note':'New note';
    $('pvNoteTitle').value=note?.title||'';
    $('pvNoteCategory').value=note?.category||'Personal';
    $('pvNoteColor').value=note?.color||'default';
    $('pvNoteTags').value=(note?.tags||[]).join(', ');
    $('pvNoteContent').value=note?.content||'';
    $('pvNoteSave').textContent='Save now';
    setFeedback('');
    setSaveState(note?'Saved':'Not saved yet');
    $('pvNoteModal').hidden=false;
    loadAttachmentChoices(note?.attachments||[]);
    state.editorBase=snapshot({title:note?.title||'',category:note?.category||'Personal',color:note?.color||'default',tags:note?.tags||[],content:note?.content||'',attachments:note?.attachments||[]});
    $('pvNoteTitle').focus();
  }
  async function persistEditor(force=false) {
    clearTimeout(state.saveTimer);
    const payload=notePayload();
    if(!payload) { setSaveState('Not saved yet'); return true; }
    const version=state.saveVersion;
    const serialized=snapshot(payload);
    if(!force && serialized===state.editorBase) return true;
    setSaveState('Saving…');
    const operation=async()=>{
      const id=state.editorId;
      const data=await api(id?'/api/notes/'+encodeURIComponent(id):'/api/notes',{
        method:id?'PATCH':'POST',body:JSON.stringify(payload)
      });
      if(!state.editorId) {
        state.editorId=data.note.id;
        $('pvNoteId').value=state.editorId;
      }
      state.editorBase=serialized;
      state.savedVersion=version;
      const index=state.notes.findIndex(item=>item.id===data.note.id);
      if(index>=0) state.notes[index]=data.note; else state.notes.unshift(data.note);
      setSaveState('Saved');
    };
    state.saveChain=state.saveChain.then(operation,operation);
    try { await state.saveChain; return true; }
    catch(error) { setSaveState('Could not save — retrying when you edit',true); setFeedback(error.message,true); return false; }
  }
  function scheduleAutosave() {
    state.saveVersion++;
    setSaveState('Unsaved changes');
    clearTimeout(state.saveTimer);
    state.saveTimer=setTimeout(()=>{persistEditor(false);},700);
  }
  async function closeEditor() {
    clearTimeout(state.saveTimer);
    const payload=notePayload();
    if(payload && snapshot(payload)!==state.editorBase) {
      const saved=await persistEditor(true);
      if(!saved) return;
    }
    $('pvNoteModal').hidden=true;
    await loadNotes();
  }
  async function saveNote(event) {
    event.preventDefault();
    const payload=notePayload();
    if(!payload) return setFeedback('Write a title or some note content first.',true);
    const saved=await persistEditor(true);
    if(saved) await closeEditor();
  }
  async function mutateNote(id, method, body, query='') {
    try { await api('/api/notes/'+encodeURIComponent(id)+query,{method,...(body?{body:JSON.stringify(body)}:{})}); await loadNotes(); }
    catch(error) { window.alert(error.message); }
  }
  function changeView(status) {
    if(!['active','archived','trashed'].includes(status)||status===state.status)return;
    state.status=status; state.query=''; $('pvNoteSearch').value='';
    $('pvQuickNote').hidden=status!=='active'; loadNotes();
  }
  let readingNoteId = null;
  async function openReader(note) {
    if (!note) return;
    await loadAvailableFiles();
    readingNoteId = note.id;
    $('pvReaderCategory').textContent = note.category || 'Personal';
    $('pvReaderTitle').textContent = note.title || 'Untitled note';
    $('pvReaderMeta').textContent = (note.updatedAt ? 'Updated ' + new Date(note.updatedAt).toLocaleString() : '') + (note.pinned ? ' · Pinned' : '');
    $('pvReaderContent').textContent = note.content || '';
    $('pvReaderTags').innerHTML = (note.tags || []).map(tag => '<span>' + esc(tag) + '</span>').join('');
    const files = (note.attachments || []).map(id => state.files.find(file => String(file.id) === String(id))).filter(Boolean);
    $('pvReaderAttachments').hidden = !files.length;
    $('pvReaderAttachmentList').innerHTML = files.map(file => '<button type="button" class="pv-reader-attachment" data-pv-reader-file="' + esc(file.id) + '"><span aria-hidden="true">' + (/^image\//.test(file.mimeType || '') ? '🖼️' : '📎') + '</span><span>' + esc(file.name) + '<small>' + esc(file.mimeType || 'File') + '</small></span><span aria-hidden="true">↗</span></button>').join('');
    $('pvNoteReader').hidden = false;
    document.body.classList.add('pv-reader-open');
  }
  function closeReader() {
    $('pvNoteReader').hidden = true;
    document.body.classList.remove('pv-reader-open');
    readingNoteId = null;
  }
  async function openReaderAttachment(id) {
    const tab = window.open('about:blank', '_blank');
    if (tab) tab.opener = null;
    try {
      const file = state.files.find(item => String(item.id) === String(id));
      const mime = file?.mimeType || '';
      const inline = /^image\/(jpeg|png|webp|gif)$/.test(mime) || ['application/pdf', 'text/plain', 'text/csv'].includes(mime);
      const result = await api('/api/vault/files/' + encodeURIComponent(id) + '/download' + (inline ? '?preview=true' : ''));
      const url = result.previewUrl || result.downloadUrl;
      if (!url) throw new Error('Attachment link could not be created.');
      if (tab) tab.location.href = url;
      else { const link = document.createElement('a'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.click(); }
    } catch (error) { if (tab) tab.close(); setFeedback(error.message, true); }
  }
  function openFromTarget(target) {
    const card=target.closest('[data-pv-note-open]');
    if(!card || target.closest('button')) return;
    const note=state.notes.find(item=>item.id===card.dataset.pvNoteOpen);
    if(note) openReader(note);
  }
  function init() {
    const root=$('personalVaultPage');
    if(!root||state.bound) return;
    state.bound=true;
    $('pvQuickNote').addEventListener('click',()=>openEditor());
    $('pvQuickNoteInput').addEventListener('focus',()=>openEditor());
    $('pvNoteSearch').addEventListener('input',event=>{state.query=event.target.value;renderNotes();});
    document.querySelectorAll('[data-pv-note-view]').forEach(button=>button.addEventListener('click',()=>changeView(button.dataset.pvNoteView)));
    $('pvNoteForm').addEventListener('submit',saveNote);
    ['pvNoteTitle','pvNoteCategory','pvNoteTags','pvNoteContent'].forEach(id=>$(id).addEventListener('input',scheduleAutosave));
    $('pvNoteColor').addEventListener('change',scheduleAutosave);
    $('pvNoteAttachmentChoices').addEventListener('change',scheduleAutosave);
    $('pvNoteClose').addEventListener('click',closeEditor);
    $('pvReaderClose').addEventListener('click',closeReader);
    $('pvReaderEdit').addEventListener('click',()=>{const note=state.notes.find(item=>item.id===readingNoteId);if(note){closeReader();openEditor(note);}});
    $('pvReaderAttachments').addEventListener('click',event=>{const button=event.target.closest('[data-pv-reader-file]');if(button)openReaderAttachment(button.dataset.pvReaderFile);});
    $('pvNoteReader').addEventListener('click',event=>{if(event.target===$('pvNoteReader'))closeReader();});
    $('pvNoteCancel').addEventListener('click',closeEditor);
    $('pvNoteModal').addEventListener('click',event=>{if(event.target===$('pvNoteModal'))closeEditor();});
    document.addEventListener('keydown',event=>{if(!$('pvNoteReader').hidden&&event.key==='Escape'){event.preventDefault();closeReader();return;}if($('pvNoteModal').hidden)return;if(event.key==='Escape'){event.preventDefault();closeEditor();}if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='s'){event.preventDefault();persistEditor(true);}if((event.ctrlKey||event.metaKey)&&event.key==='Enter'){event.preventDefault();closeEditor();}});
    $('pvNotesList').addEventListener('click',event=>{
      openFromTarget(event.target);
      const pin=event.target.closest('[data-pv-note-pin]'), archive=event.target.closest('[data-pv-note-archive]'), trash=event.target.closest('[data-pv-note-trash]'), restore=event.target.closest('[data-pv-note-restore]'), remove=event.target.closest('[data-pv-note-delete]');
      if(pin){const note=state.notes.find(item=>item.id===pin.dataset.pvNotePin);if(note)mutateNote(note.id,'PATCH',{pinned:!note.pinned});}
      else if(archive){mutateNote(archive.dataset.pvNoteArchive,'PATCH',{status:'archived',pinned:false});}
      else if(trash){if(window.confirm('Move this note to Trash? You can restore it later. Attached files will remain in your vault.'))mutateNote(trash.dataset.pvNoteTrash,'DELETE');}
      else if(restore){mutateNote(restore.dataset.pvNoteRestore,'PATCH',{status:'active'});}
      else if(remove){if(window.confirm('Permanently delete this note? This cannot be undone. Attached files will remain in your Vault.'))mutateNote(remove.dataset.pvNoteDelete,'DELETE',null,'?permanent=true');}
    });
    $('pvNotesList').addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&event.target.matches('[data-pv-note-open]')){event.preventDefault();openFromTarget(event.target);}});
  }
  window.PersonalVaultNotes=Object.freeze({load:loadNotes});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();