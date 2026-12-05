'use strict';

const FolderMedia = (() => {
  const encryptedRefs = new WeakMap();

  function collect(html, names) {
    const refs = /(?:https:\/\/media\.memo\/|\bdata-file\s*=\s*["'])((?:sketch_)?\d{8}_\d{6}_[0-9a-f]{8}\.[a-z0-9]+)(?=["'\s<>)?#]|$)/gi;
    let match;
    while ((match = refs.exec(html || ''))) names.add(match[1].toLowerCase());
  }

  async function references(notes, key) {
    const names = new Set();
    for (const note of notes) {
      collect(note.html, names);
      for (const revision of note.history || []) collect(revision.html, names);
      if (note.locked && note.enc) {
        if (!encryptedRefs.has(note.enc)) {
          const local = new Set();
          collect(await CryptoBox.decryptText(key, note.enc), local);
          encryptedRefs.set(note.enc, local);
        }
        for (const name of encryptedRefs.get(note.enc)) names.add(name);
      }
    }
    return names;
  }

  async function unlock(key) {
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
    if (Bridge.isWV2) await Bridge.call('folderMediaSession', {});
  }

  async function prepare(privateNotes, publicNotes, key) {
    if (!Bridge.isWV2) return async () => {};
    const hidden = await references(privateNotes, key);
    const visible = await references(publicNotes, key);
    const names = [...hidden].filter(name => !visible.has(name));
    const publicNames = [...visible];
    if (names.length) await Bridge.call('prepareFolderMedia', { names });
    return async () => {
      if (names.length || publicNames.length)
        await Bridge.call('finishFolderMedia', { names, publicNames });
    };
  }

  return { unlock, lock, prepare };
})();
