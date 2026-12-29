function access(mode, callback) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('l-pumsem-manual', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction('files', mode);
        const request = callback(transaction.objectStore('files'));
        transaction.oncomplete = () => { db.close(); resolve(request.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

const revisionKey = standard => standard === 'landscape' ? 'revision' : standard + '-revision';
export const loadManual = standard => access('readonly', store => store.get(revisionKey(standard)));
export const saveManual = (standard, value) => access('readwrite', store => store.put(value, revisionKey(standard)));
export const deleteManual = standard => access('readwrite', store => store.delete(revisionKey(standard)));
export const loadTemplate = () => access('readonly', store => store.get('template'));
export const saveTemplate = file => access('readwrite', store => store.put(file, 'template'));
export const deleteTemplate = () => access('readwrite', store => store.delete('template'));
