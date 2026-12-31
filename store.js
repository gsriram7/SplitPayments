// All writes go through the same-origin cookie vault. Each payment changes a single small cookie.
const prefix = 'splitlog_';
const initialPeople = () => [1, 2].map((slot) => ({ id: 'slot-' + slot, slot, name: '' }));
let vault;

export async function openStore(frame) {
  // A real document at the cookie path works consistently across browsers.
  // The scoped worker handles only the vault and never controls the public app.
  if ('serviceWorker' in navigator) {
    const registration = await navigator.serviceWorker.register('./cookie-vault/worker.js');
    if (!registration.active) {
      const worker = registration.installing || registration.waiting;
      if (worker && worker.state !== 'activated') {
        await new Promise((resolve, reject) => {
          const check = () => {
            if (worker.state === 'activated') resolve();
            if (worker.state === 'redundant')
              reject(new Error('Cookie storage could not start. Reload to try again.'));
          };
          worker.addEventListener('statechange', check);
          check();
        });
      }
    }
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Cookie storage could not open. Reload to try again.')),
      8000,
    );
    frame.addEventListener(
      'load',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    frame.src = './cookie-vault/index.html';
  });
  vault = frame.contentDocument;
}
function cookies() {
  if (!vault) throw new Error('Cookie storage is unavailable. Reload the page to try again.');
  return Object.fromEntries(
    vault.cookie
      .split(/;\s*/)
      .filter((x) => x.startsWith(prefix))
      .map((x) => {
        const at = x.indexOf('=');
        return [x.slice(0, at), x.slice(at + 1)];
      }),
  );
}
function pack(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(Array.from(bytes, (n) => String.fromCharCode(n)).join(''));
}
function unpack(value) {
  try {
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0))));
  } catch {
    throw new Error(
      'A trip cookie could not be read. Check the browser’s cookie data before resetting.',
    );
  }
}
function write(key, value) {
  const path = vault.location.pathname;
  const secure = location.protocol === 'https:' ? '; Secure' : '';
  vault.cookie =
    key +
    '=' +
    (value ?? '') +
    '; Path=' +
    path +
    '; SameSite=Strict; Max-Age=' +
    (value === null ? 0 : 34560000) +
    secure;
  if ((cookies()[key] ?? null) !== value)
    throw new Error(
      'The browser could not save this change. Check cookie permissions or export your trip.',
    );
}
const pages = (jar) =>
  Object.keys(jar)
    .filter((k) => k.startsWith(prefix + 'log_'))
    .sort();
export function readTrip() {
  const jar = cookies();
  return {
    people: jar[prefix + 'people'] ? unpack(jar[prefix + 'people']) : initialPeople(),
    entries: pages(jar)
      .flatMap((key) => unpack(jar[key]))
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id)),
  };
}
export function savePeople(people) {
  const value = pack(people);
  if (value.length > 3500)
    throw new Error(
      'This people list is too large for a cookie. Shorten the names or remove unused rows.',
    );
  write(prefix + 'people', value);
}
export function addEntry(entry) {
  const jar = cookies();
  const keys = pages(jar);
  // Without Web Locks, unique pages keep simultaneous appends in separate tabs independent.
  const last = navigator.locks && keys.at(-1);
  if (last) {
    const combined = pack([...unpack(jar[last]), entry]);
    if (combined.length <= 3500) {
      write(last, combined);
      return;
    }
  }
  if (keys.length >= 80)
    throw new Error(
      'Trip storage is full. Download the report and reset the trip before recording more.',
    );
  const value = pack([entry]);
  if (value.length > 3500)
    throw new Error('This entry is too large. Shorten the clue or location, or use fewer named people.');
  write(prefix + 'log_' + Date.now() + '_' + entry.id, value);
}
export function undoEntry(id) {
  const jar = cookies();
  for (const key of pages(jar)) {
    const rows = unpack(jar[key]);
    const kept = rows.filter((row) => row.id !== id);
    if (kept.length !== rows.length) {
      write(key, kept.length ? pack(kept) : null);
      return;
    }
  }
}
export function updateTime(original, time) {
  const jar = cookies();
  for (const key of pages(jar)) {
    const rows = unpack(jar[key]);
    const index = rows.findIndex((row) => row.id === original.id);
    if (index < 0) continue;
    if (rows[index].at !== original.at)
      throw new Error('This time changed in another tab. Reopen the purchase to edit it.');
    rows[index] = { ...rows[index], loggedAt: rows[index].loggedAt ?? Date.parse(original.at), ...time };
    write(key, pack(rows));
    return;
  }
  throw new Error('This purchase has been removed.');
}
export function resetTrip() {
  const jar = cookies();
  for (const key of pages(jar)) write(key, null);
}
export function change(work) {
  return navigator.locks
    ? navigator.locks.request('splitlog:' + vault.location.pathname, work)
    : Promise.resolve().then(work);
}
