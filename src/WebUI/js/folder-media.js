'use strict';

const FolderMedia = (() => {
  const encryptedRefs = new WeakMap();
  let lastPreparedSignature = '';

  function collect(html, names) {
    extractMediaNamesFromHtml(html, names);
  }

  async function references(notes, key) {
    const names = new Set();
    for (const note of notes) {
      collect(note.html, names);
      for (const revision of note.history || []) collect(revision.html, names);
      if (note.locked && note.enc && key) {
        if (!encryptedRefs.has(note.enc)) {
          const local = new Set();
          collect(await CryptoBox.decryptText(key, note.enc, 'note:' + note.id), local);
          encryptedRefs.set(note.enc, local);
        }
        for (const name of encryptedRefs.get(note.enc)) names.add(name);
      }
    }
    return names;
  }

  async function unlock(key) {
    lastPreparedSignature = '';
    if (!Bridge.isWV2) return;
    // Only a domain-separated media key crosses the native bridge.
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
    const material = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    raw.fill(0);
    const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', material, new TextEncoder().encode('Memo folder media key v1')));
    try { await Bridge.call('folderMediaSession', { key: btoa(String.fromCharCode(...bytes)) }); }
    finally { bytes.fill(0); }
  }

  async function lock() {
    lastPreparedSignature = '';
    if (Bridge.isWV2) await Bridge.call('folderMediaSession', {});
  }

  function invalidateSyncCache() {
    lastPreparedSignature = '';
  }

  async function prepare(privateNotes, publicNotes, key, forceSync) {
    if (!Bridge.isWV2) return async () => {};
    const hidden = await references(privateNotes, key);
    const visible = await references(publicNotes, key);
    const names = [...hidden].filter(name => !visible.has(name)).sort();
    const publicNames = [...visible].sort();
    const signature = names.join(',') + '|' + publicNames.join(',');
    if (!forceSync && signature === lastPreparedSignature) {
      return async () => {};
    }
    if (names.length) await Bridge.call('prepareFolderMedia', { names });
    return async () => {
      if (names.length || publicNames.length)
        await Bridge.call('finishFolderMedia', { names, publicNames });
      lastPreparedSignature = signature;
    };
  }

  async function collectAllReferences(notes, key) {
    return Array.from(await references(notes, key));
  }

  return { unlock, lock, prepare, invalidateSyncCache, collectAllReferences };
})();
