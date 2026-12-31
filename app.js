import {
  openStore,
  readTrip,
  savePeople,
  addEntry,
  undoEntry,
  resetTrip,
  updateTime,
  change,
} from './store.js';
import {
  label,
  makeEntry,
  isMapsLink,
  entryTitle,
  exportTrip,
  allocation,
  snapshotPeople,
  owedPercent,
  displayPercent,
  localDate,
  prompt,
} from './ledger.js';

import { timePicker } from './purchase-time.js';
import { attachPlacePicker, bindLocationButton } from './location-picker.js';

const $ = (id) => document.getElementById(id);
function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}
function icon(name, className = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  use.setAttribute('href', '#' + name);
  svg.append(use);
  return svg;
}
function button(text, className, action) {
  const node = el('button', className, text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}
function field(text, control) {
  const node = el('label', '', text);
  node.append(control);
  return node;
}
function input(type, value = '') {
  const node = el('input');
  node.type = type;
  node.value = value;
  return node;
}
let trip;
let selected = new Set();
let groupSize = null;
let editedTime = null;
const paymentRows = [];
let purchaseLocation = null;
let pendingGps = null;
let saving = false;
const channel =
  'BroadcastChannel' in window
    ? new BroadcastChannel('splitlog:' + new URL('.', location.href).pathname)
    : null;
const shortDate = (value) =>
  new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(
    new Date(value + 'T12:00:00'),
  );
function notify(message, undo) {
  $('live').textContent = message;
  const note = el('div', 'toast');
  note.append(el('span', '', message));
  $('notices').append(note);
  if (undo) {
    const expires = Date.now() + 5000;
    const control = button('Undo · 5s', '', async () => {
      if (Date.now() >= expires) return;
      try {
        await mutate(() => undoEntry(undo));
        note.remove();
        notify('Purchase undone');
      } catch (err) {
        notify(err.message);
      }
    });
    note.append(control);
    const tick = setInterval(() => {
      const left = Math.ceil((expires - Date.now()) / 1000);
      if (left <= 0 || !note.isConnected) {
        clearInterval(tick);
        note.remove();
      } else control.textContent = 'Undo · ' + left + 's';
    }, 150);
  } else setTimeout(() => note.remove(), 4800);
}
function modal(title) {
  $('modal-title').textContent = title;
  $('modal-body').replaceChildren();
  $('modal').showModal();
  return $('modal-body');
}
$('dismiss').onclick = () => $('modal').close();
$('modal').onclick = (event) => {
  if (event.target === $('modal') && event.offsetX < 0) $('modal').close();
};
async function mutate(work) {
  await change(work);
  refresh();
  channel?.postMessage('updated');
}
function refresh() {
  const next = readTrip();
  const firstLoad = !trip;
  const peopleChanged = JSON.stringify(trip?.people) !== JSON.stringify(next.people);
  const oldSelection = trip ? JSON.stringify(selectedPeople()) : null;
  trip = next;
  selected = new Set([...selected].filter((id) => trip.people.some((p) => p.id === id)));
  if ((firstLoad || (oldSelection !== '[]' && !selected.size)) && trip.people.length) {
    selected.add(trip.people[0].id);
  }
  if (peopleChanged) renderPeople();
  if (firstLoad || oldSelection !== JSON.stringify(selectedPeople())) selectionChanged();
  renderReceipt();
  if (document.body.dataset.route === 'history') renderHistory();
}
function renderPeople() {
  const list = $('people');
  list.replaceChildren();
  trip.people.forEach((person, i) => {
    const chip = button('', 'person', () => {
      if (selected.has(person.id)) selected.delete(person.id);
      else selected.add(person.id);
      renderPeople();
      selectionChanged();
      list.querySelectorAll('button')[i]?.focus({ preventScroll: true });
    });
    chip.title = 'Select ' + label(person) + ' for this purchase';
    chip.setAttribute('aria-pressed', String(selected.has(person.id)));
    const initials = person.name
      ? person.name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => Array.from(s)[0])
          .join('')
          .toUpperCase()
      : 'P' + person.slot;
    chip.append(el('span', 'avatar' + (i % 2 ? ' alt' : ''), initials), el('span', '', label(person)));
    if (selected.has(person.id)) chip.append(icon('check'));
    list.append(chip);
  });
}
function selectedPeople() {
  return trip.people.filter((person) => selected.has(person.id));
}
function sharedCount() {
  return groupSize ?? Math.max(2, selected.size + 1);
}
// Keep the browser's keyboard/focus handling and leave an accessible inline explanation.
function showFieldErrors(form, message) {
  message.setAttribute('role', 'alert');
  form.addEventListener(
    'invalid',
    (event) => {
      const control = event.target;
      control.setAttribute('aria-invalid', 'true');
      message.textContent = control.dataset.validationMessage || control.validationMessage;
    },
    true,
  );
  form.addEventListener('input', () => {
    message.textContent = '';
    for (const control of form.querySelectorAll('[aria-invalid]'))
      control.removeAttribute('aria-invalid');
  });
}
function shareChoices(select, defaultPercent, custom = null) {
  const values = Array.from({ length: 101 }, (_, i) => i);
  const rounded = Number(defaultPercent.toFixed(2));
  if (!values.includes(rounded)) values.push(rounded);
  if (custom != null && !values.includes(custom)) values.push(custom);
  values.sort((a, b) => a - b);
  select.replaceChildren(new Option('Custom…', 'custom'));
  for (const n of values) {
    const isEqual = n === rounded;
    // The empty value preserves exact equal weights even when the displayed figure is rounded.
    select.add(new Option(n + '%', isEqual ? '' : String(n)));
  }
  if (custom === rounded) select.add(new Option(custom + '% (custom)', String(custom)));
  select.value = custom == null ? '' : String(custom);
  select.dataset.previous = select.value;
  select.title = 'Combined share owed. Equal shares default to ' + rounded + '%.';
}
function editPercent(select) {
  const previous = select.dataset.previous ?? '';
  select.value = previous;
  const body = modal('Custom percentage'),
    form = el('form', 'dialog-form');
  const percent = input(
    'number',
    previous || String(Number(owedPercent(sharedCount(), null).toFixed(2))),
  );
  percent.name = 'customPercent';
  percent.required = true;
  percent.min = '0';
  percent.max = '100';
  percent.step = '0.01';
  percent.inputMode = 'decimal';
  percent.dataset.validationMessage = 'Enter a percentage from 0 to 100 with up to two decimal places.';
  const error = el('p', 'error');
  showFieldErrors(form, error);
  form.append(
    field('Total percentage the recipients owe', percent),
    error,
    el('button', 'primary', 'Set percentage'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    shareChoices(select, owedPercent(sharedCount(), null), Number(percent.value));
    $('modal').close();
  };
  body.append(form);
  percent.focus();
  percent.select();
}
function initRows() {
  for (const mode of ['shared', 'full']) {
    const row = $('payment-template').content.firstElementChild.cloneNode(true);
    row.dataset.mode = mode;
    if (mode === 'full') {
      row.querySelector('.coin').classList.add('full');
      row.elements.percent.add(new Option('100%', '100'));
      row.elements.percent.disabled = true;
      row.elements.percent.title = 'Paid for means the recipients owe the full cost.';
    } else {
      row.elements.percent.onchange = () => {
        if (row.elements.percent.value === 'custom') editPercent(row.elements.percent);
        else row.elements.percent.dataset.previous = row.elements.percent.value;
      };
    }
    showFieldErrors(row, row.querySelector('.row-error'));
    row.onsubmit = (event) => {
      event.preventDefault();
      record(row);
    };
    paymentRows.push(row);
    $('payment-rows').append(row);
  }
}
function updateRowLabels() {
  for (const row of paymentRows) {
    const shared = row.dataset.mode === 'shared';
    const count = shared ? sharedCount() : 0;
    const people = snapshotPeople(selectedPeople());
    const names = allocation({ id: 'preview', count, people })
      .slice(1)
      .map((p) => p.name);
    const title =
      (shared ? 'Split with ' : 'Paid for ') +
      (names.length > 3
        ? names.slice(0, 2).join(', ') + ' + ' + (names.length - 2) + ' more'
        : names.join(' + '));
    row.querySelector('.action-name').textContent = title;
    row.querySelector('.log-action').title =
      (shared ? 'Log split with ' : 'Log payment for ') + names.join(', ');
    if (shared) shareChoices(row.elements.percent, owedPercent(count, null));
  }
  $('custom').lastElementChild.textContent = 'Group size · ' + sharedCount();
}
function selectionChanged() {
  groupSize = null;
  updateRowLabels();
}
function editPurchaseTime(row) {
  const now = new Date();
  const initial = row ||
    editedTime || {
      date: localDate(now),
      localTime: now.toTimeString().slice(0, 8),
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      offset: -now.getTimezoneOffset(),
    };
  const body = modal('Purchase date and time');
  body.append(
    timePicker(
      initial,
      async (time) => {
        if (row) {
          await mutate(() => updateTime(row, time));
          notify('Purchase time updated');
        } else {
          editedTime = time;
          showPurchaseTime();
        }
        $('modal').close();
      },
      row
        ? null
        : () => {
            editedTime = null;
            showPurchaseTime();
            $('modal').close();
          },
    ),
  );
}
function showPurchaseTime() {
  const text = editedTime
    ? shortDate(editedTime.date) + ' · ' + editedTime.localTime.slice(0, 5)
    : 'Now · Edit date/time';
  $('purchase-time').lastElementChild.textContent = text;
}
function renderReceipt() {
  const rows = trip.entries;
  $('receipt-count').textContent = String(rows.length).padStart(2, '0');
  const last = rows.at(-1);
  $('latest').textContent = last ? shortDate(last.date) + ' · ' + last.localTime.slice(0, 5) : '—';
  $('started').textContent = rows.length ? shortDate(rows[0].date) : '—';
}
function renderHistory() {
  const rows = trip.entries;
  $('history-count').textContent = rows.length + (rows.length === 1 ? ' entry' : ' entries');
  const list = $('history-list');
  list.replaceChildren();
  if (!rows.length) {
    const empty = el('div', 'empty');
    empty.append(
      icon('history'),
      el('strong', '', 'No purchases yet'),
      el('p', '', 'Choose people and log your first purchase.'),
    );
    list.append(empty);
  }
  for (const row of [...rows].reverse()) {
    const item = el('article', 'history-row');
    item.append(
      el('b', '', entryTitle(row)),
      el('small', '', row.date + ' · ' + row.localTime + ' · ' + row.zone),
    );
    const details = [
      row.count ? 'Split ' + row.count + ' ways' : 'Paid in full',
      displayPercent(owedPercent(row.count, row.percentBP)) + ' owed',
    ];
    if (row.amount != null) details.push('approx. $' + Number(row.amount).toFixed(2));
    if (row.clue) details.push(row.clue);
    if (row.location?.place) details.push(row.location.place);
    else if (row.location?.latitude != null)
      details.push(row.location.source === 'map' ? 'Map pin saved' : 'Device location saved');
    const summary = el('small', '', details.join(' · '));
    const point = row.location;
    const mapsUrl = point?.maps_url || (Number.isFinite(point?.latitude) && Number.isFinite(point?.longitude)
      ? 'https://www.google.com/maps/search/?api=1&query=' + point.latitude + ',' + point.longitude
      : null);
    if (mapsUrl && isMapsLink(mapsUrl)) {
      const link = el('a', '', 'View on Google Maps');
      link.href = mapsUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      summary.append(' · ', link);
    }
    item.append(summary, button('Edit date and time', 'link-button', () => editPurchaseTime(row)));
    list.append(item);
  }
}
function route() {
  const hash = location.hash.slice(1);
  const page = ['history', 'reports'].includes(hash) ? hash : 'log';
  document.body.dataset.route = page;
  if (page === 'history' && trip) renderHistory();
  const titles = {
    log: ['Quick log', 'One tap to record a shared purchase.'],
    history: ['History', 'Your purchases, newest purchase first.'],
    reports: ['Reports', 'Reconcile your trip with your card statement.'],
  };
  [$('title').textContent, $('subtitle').textContent] = titles[page];
  document.querySelectorAll('[data-nav]').forEach((a) => {
    const active = a.dataset.nav === page;
    a.toggleAttribute('aria-current', active);
    if (active) a.setAttribute('aria-current', 'page');
    $(a.dataset.nav + '-view').hidden = !active;
  });
}
function clearSharedDetails() {
  setLocation(null);
  editedTime = null;
  showPurchaseTime();
}
async function record(form) {
  if (saving) return;
  saving = true;
  try {
    const { cost, percent, clue } = form.elements;
    const count = form.dataset.mode === 'shared' ? sharedCount() : 0;
    const row = makeEntry(
      count,
      selectedPeople(),
      {
        clue: clue.value.trim(),
        amount: cost.value === '' ? null : Number(cost.value),
        location: purchaseLocation,
        percentBP: percent.value === '' ? null : Math.round(Number(percent.value) * 100),
      },
      editedTime,
    );
    if (pendingGps) {
      if (!(await pendingGps.done)) return;
      row.location = purchaseLocation;
    }
    await mutate(() => addEntry(row));
    cost.value = '';
    clue.value = '';
    if (count) {
      percent.value = '';
      percent.dataset.previous = '';
    }
    clearSharedDetails();
    notify('Saved · ' + entryTitle(row), row.id);
  } catch (err) {
    form.querySelector('.row-error').textContent = err.message;
  } finally {
    saving = false;
  }
}
function setLocation(value) {
  pendingGps?.cancel();
  pendingGps = null;
  purchaseLocation = value;
  $('location').lastElementChild.textContent = value ? 'Edit location' : 'Add location';
}
function useDeviceLocation() {
  if (pendingGps) return;
  if (!navigator.geolocation) {
    notify('Location is unavailable on this browser.');
    return;
  }
  $('location').lastElementChild.textContent = 'Locating…';
  const request = {};
  pendingGps = request;
  request.done = new Promise((resolve) => {
    // A browser permission prompt can stay open beyond the geolocation timeout.
    const timer = setTimeout(() => finish(null), 8000);
    request.cancel = () => {
      clearTimeout(timer);
      resolve(false);
    };
    function finish(pos) {
      if (request !== pendingGps) return;
      clearTimeout(timer);
      pendingGps = null;
      if (pos) {
        setLocation({
          latitude: +pos.coords.latitude.toFixed(5),
          longitude: +pos.coords.longitude.toFixed(5),
          accuracy_m: Math.round(pos.coords.accuracy),
        });
        notify('Device location added');
      } else {
        setLocation(purchaseLocation);
        notify('Location unavailable. You can still save the purchase.');
      }
      resolve(true);
    }
    try {
      navigator.geolocation.getCurrentPosition(finish, () => finish(null), {
        timeout: 7000, maximumAge: 60000,
      });
    } catch {
      finish(null);
    }
  });
}
function editLocation() {
  if (pendingGps) setLocation(purchaseLocation);
  const body = modal('Purchase location');
  const form = el('form', 'dialog-form');
  const place = input('text', purchaseLocation?.place);
  place.name = 'place';
  place.maxLength = 160;
  place.placeholder = 'Business, address, or city';
  place.autocomplete = 'off';
  const maps = input('url', purchaseLocation?.maps_url);
  maps.name = 'mapsUrl';
  maps.placeholder = 'Paste a link from Google Maps';
  maps.dataset.validationMessage = 'Paste a full Google Maps link, including https://.';
  const error = el('p', 'error');
  showFieldErrors(form, error);
  const results = el('div', 'place-results');
  const status = el('small', 'place-status');
  status.setAttribute('role', 'status');
  const area = el('div', 'place-map');
  area.setAttribute('aria-label', 'Purchase location map');
  form.append(
    field('Search for a place', place), results, status, area,
    el('p', 'hint', 'Choose a suggestion or tap the map to drop a pin.'),
    field('Google Maps link (optional)', maps),
    error,
    el('button', 'primary', 'Save location'),
    button('Use current location', 'secondary', () => {
      $('modal').close();
      useDeviceLocation();
    }),
  );
  if (purchaseLocation) {
    form.append(
      button('Remove location', 'link-button', () => {
        setLocation(null);
        $('modal').close();
      }),
    );
  }
  body.append(form);
  const getPoint = attachPlacePicker({
    dialog: $('modal'), area, search: place, mapsUrl: maps, results, status, initial: purchaseLocation,
  });
  form.onsubmit = (event) => {
    event.preventDefault();
    const name = place.value.trim();
    const url = maps.value.trim();
    const point = getPoint();
    let invalid;
    if (!name && !url && !point) {
      invalid = place;
      error.textContent = 'Enter a place, an address, or a Google Maps link.';
    } else if (url && !isMapsLink(url)) {
      invalid = maps;
      error.textContent = 'Use an HTTPS Google Maps place link or a Maps share link.';
    } else if (url.length > 1600) {
      invalid = maps;
      error.textContent = 'This link is too long. In Google Maps, use Share → Copy link.';
    }
    if (invalid) {
      invalid.setAttribute('aria-invalid', 'true');
      invalid.focus();
      return;
    }
    setLocation(point || { source: 'manual', ...(name && { place: name }), ...(url && { maps_url: url }) });
    $('modal').close();
  };
  place.focus();
}
function managePeople() {
  const body = modal('Edit people');
  const form = el('form', 'dialog-form'),
    names = el('div', 'name-list'),
    error = el('p', 'error');
  showFieldErrors(form, error);
  const base = JSON.stringify(trip.people);
  let next = Math.max(0, ...trip.people.map((p) => p.slot)) + 1;
  const rows = [];
  function add(person) {
    const line = el('div', 'name-line'),
      name = input('text', person.name);
    name.placeholder = 'Person-' + person.slot;
    name.maxLength = 36;
    const entry = { person, name };
    rows.push(entry);
    line.append(field('Person ' + person.slot, name));
    const remove = button('Delete', 'secondary remove-person', () => {
      rows.splice(rows.indexOf(entry), 1);
      line.remove();
    });
    remove.setAttribute('aria-label', 'Delete ' + label(person));
    line.append(remove);
    names.append(line);
    return name;
  }
  trip.people.forEach(add);
  const more = button('Add another person', 'secondary', () =>
    add({ id: crypto.randomUUID(), slot: next++, name: '' }).focus(),
  );
  const save = el('button', 'primary', 'Save people');
  save.type = 'submit';
  form.append(
    el(
      'p',
      'hint',
      'Add, rename, or delete people. Saved purchases keep the names recorded at the time.',
    ),
    names,
    more,
    error,
    save,
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    const people = rows.map(({ person, name }) => ({ ...person, name: name.value.trim() }));
    const keys = people.map((p) => label(p).normalize('NFC').toLowerCase());
    const duplicate = keys.findIndex((key, i) => keys.indexOf(key) !== i);
    if (duplicate >= 0) {
      rows[duplicate].name.setAttribute('aria-invalid', 'true');
      rows[duplicate].name.focus();
      error.textContent = 'Use a distinct name for each person.';
      return;
    }
    try {
      await mutate(() => {
        if (JSON.stringify(readTrip().people) !== base)
          throw new Error('People changed in another tab. Close and reopen this list to edit.');
        const roster = people.length
          ? people
          : [1, 2].map((slot) => ({ id: crypto.randomUUID(), slot, name: '' }));
        savePeople(roster);
      });
      $('modal').close();
      notify('People saved');
    } catch (err) {
      error.textContent = err.message;
    }
  };
  body.append(form);
  names.querySelector('input')?.focus();
}
function customSplit() {
  const body = modal('Shared group size'),
    form = el('form', 'dialog-form');
  const count = input('number', String(sharedCount()));
  count.min = String(Math.max(2, selected.size + 1));
  count.max = '100';
  count.required = true;
  const apply = el('button', 'primary', 'Set group size');
  const error = el('p', 'error');
  count.dataset.validationMessage =
    'Enter a whole group size from ' + count.min + ' to 100, including you.';
  showFieldErrors(form, error);
  form.append(
    el(
      'p',
      'hint',
      'Include yourself and everyone sharing the cost. Extra places get numbered placeholders. Paid for uses the selected recipients.',
    ),
    field('Total people', count),
    error,
    apply,
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    groupSize = Number(count.value);
    paymentRows[0].elements.percent.value = '';
    updateRowLabels();
    $('modal').close();
  };
  body.append(form);
}
function downloadReport(tripName, start = null, end = null) {
  const report = exportTrip(readTrip(), start, end, tripName);
  if (!report.entries.length)
    throw new Error(
      start || end
        ? 'No purchases in this date range.'
        : 'Log a purchase before downloading your report.',
    );
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2) + '\n'], { type: 'application/json' }),
  );
  const a = el('a');
  a.href = url;
  const fileName =
    tripName
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}._ -]+/gu, '-')
      .replace(/[ .-]+$/g, '') || 'trip';
  a.download = 'splitlog-' + fileName + (start ? '-' + start + '-to-' + end : '') + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  notify(
    'Downloaded ' + report.entries.length + (report.entries.length === 1 ? ' purchase' : ' purchases'),
  );
}
function nameReport(ranged) {
  const body = modal(ranged ? 'Download date range' : 'Download trip report'),
    form = el('form', 'dialog-form'),
    dates = el('div', 'inline-fields');
  const days = trip.entries.map((r) => r.date).sort(),
    today = localDate(new Date());
  const start = input('date', days[0] || today),
    end = input('date', days.at(-1) || today);
  const tripName = input('text');
  tripName.name = 'tripName';
  tripName.required = true;
  tripName.maxLength = 80;
  tripName.placeholder = 'e.g. Winter weekend';
  start.required = end.required = ranged;
  dates.append(field('From', start), field('Through', end));
  const error = el('p', 'error'),
    save = el('button', 'primary', 'Download report');
  save.type = 'submit';
  tripName.dataset.validationMessage = 'Enter a trip name for the report.';
  showFieldErrors(form, error);
  form.append(field('Trip name', tripName));
  if (ranged)
    form.append(el('p', 'hint', 'Both dates are included, using the local purchase date.'), dates);
  form.append(error, save);
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = tripName.value.trim();
    if (!name) {
      error.textContent = 'Enter a trip name.';
      tripName.setAttribute('aria-invalid', 'true');
      tripName.focus();
      return;
    }
    if (ranged && start.value > end.value) {
      error.textContent = 'The end date must be on or after the start date.';
      end.setAttribute('aria-invalid', 'true');
      end.focus();
      return;
    }
    try {
      downloadReport(name, ranged ? start.value : null, ranged ? end.value : null);
      $('modal').close();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  body.append(form);
}
async function copyPrompt() {
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(prompt);
    notify('Prompt copied · paste it into your AI chat');
  } catch {
    const body = modal('Copy AI prompt'),
      area = el('textarea');
    area.value = prompt;
    area.readOnly = true;
    area.rows = 8;
    area.setAttribute('aria-label', 'AI matching prompt');
    body.append(el('p', 'hint', 'Select and copy the prompt, then paste it into your AI chat.'), area);
    area.focus();
    area.select();
    if (document.execCommand('copy')) {
      $('modal').close();
      notify('Prompt copied');
    }
  }
}
function confirmReset() {
  const body = modal('Reset transaction logs?'),
    form = el('form', 'dialog-form');
  const err = el('p', 'error');
  const confirm = el('button', 'primary', 'Reset logs');
  const edit = el('button', 'secondary', 'Reset logs and edit people');
  form.append(
    el(
      'p',
      'hint',
      'This removes every logged purchase from this browser. Your saved people stay available for the next trip.',
    ),
    err,
    confirm,
    edit,
  );
  form.onsubmit = async (event) => {
    event.preventDefault();
    const editAfter = event.submitter === edit;
    try {
      await mutate(resetTrip);
      for (const row of paymentRows) {
        row.elements.cost.value = '';
        row.elements.clue.value = '';
      }
      selectionChanged();
      clearSharedDetails();
      $('notices').replaceChildren();
      $('modal').close();
      location.hash = 'log';
      notify('Transaction logs reset');
      if (editAfter) managePeople();
    } catch (error) {
      err.textContent = error.message;
    }
  };
  body.append(form);
}
$('today').append(
  icon('calendar'),
  new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(
    new Date(),
  ),
);
window.addEventListener('hashchange', route);
route();
document.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', copyPrompt));
try {
  await openStore($('vault'));
  initRows();
  refresh();
  showPurchaseTime();
  $('purchase-time').onclick = () => editPurchaseTime(null);
  $('reset').onclick = confirmReset;
  $('manage').onclick = managePeople;
  $('custom').onclick = customSplit;
  bindLocationButton($('location'), () => purchaseLocation ? editLocation() : useDeviceLocation(), editLocation);
  $('pick-location').onclick = editLocation;
  document.querySelectorAll('[data-range]').forEach((b) => (b.onclick = () => nameReport(true)));
  document.querySelectorAll('[data-download]').forEach((b) => (b.onclick = () => nameReport(false)));
  const sync = () => {
    try {
      refresh();
    } catch (err) {
      notify(err.message);
    }
  };
  channel?.addEventListener('message', sync);
  window.addEventListener('pageshow', sync);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) sync();
  });
} catch (err) {
  $('payment-rows').replaceChildren(el('p', 'error', err.message));
}
