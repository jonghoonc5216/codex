function access(mode, callback) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('l-pumsem-manual', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction('files', mode);
      const request = callback(transaction.objectStore('files'));
      transaction.oncomplete = () => { db.close(); resolve(request.result); };
      transaction.onabort = () => { db.close(); reject(transaction.error); };
    };
  });
}

export const loadManual = () => access('readonly', store => store.get('revision'));
export const saveManual = value => access('readwrite', store => store.put(value, 'revision'));
export const deleteManual = () => access('readwrite', store => store.delete('revision'));
