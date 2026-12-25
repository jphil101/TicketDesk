// Reads what the app has stored on a device (IndexedDB), the way the old suites read localStorage.
// Seeding still goes through localStorage: the app moves those lists into IndexedDB when it loads.
const rows = (page, kind = 'tasks') => page.evaluate(kind => new Promise((res, rej) => {
  const rq = indexedDB.open('ticketdesk', 1);
  rq.onerror = () => rej(rq.error);
  rq.onsuccess = () => {
    const db = rq.result; if (!db.objectStoreNames.contains('rows')) { db.close(); return res([]); }
    const st = db.transaction('rows').objectStore('rows'), k = st.getAllKeys(), v = st.getAll();
    v.onsuccess = () => { db.close(); res(v.result.filter((_, i) => k.result[i].startsWith(kind + ':'))); };
    v.onerror = () => rej(v.error);
  };
}), kind);
const row = async (page, test, kind) => (await rows(page, kind)).find(test);
module.exports = {rows, row};
