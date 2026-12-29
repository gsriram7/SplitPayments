// Interpret wall-clock input in the purchase's own zone, even when editing after travel.
export function purchaseTime(day, clock, zone, originalOffset) {
  const wall = day + 'T' + clock + ':00';
  const target = Date.parse(wall + 'Z');
  if (!Number.isFinite(target)) throw new Error('Choose a valid purchase date and time.');
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  function wallMillis(instant) {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map((p) => [p.type, p.value]));
    return Date.parse(
      parts.year +
        '-' +
        parts.month +
        '-' +
        parts.day +
        'T' +
        parts.hour +
        ':' +
        parts.minute +
        ':' +
        parts.second +
        'Z',
    );
  }
  // Checking both sides of a clock change also finds repeated or missing local minutes.
  const offsets = new Set();
  if (Number.isFinite(originalOffset)) offsets.add(originalOffset);
  for (const delta of [-86400000, 0, 86400000]) {
    const instant = target + delta;
    offsets.add((wallMillis(instant) - instant) / 60000);
  }
  for (const offset of offsets) {
    const instant = target - offset * 60000;
    if (wallMillis(instant) === target) {
      return { at: new Date(instant).toISOString(), date: day, localTime: clock + ':00', zone, offset };
    }
  }
  throw new Error('This local time falls in a clock change. Choose another time.');
}

export function timePicker(initial, apply, useNow) {
  const [year, month, day] = initial.date.split('-').map(Number);
  const [hour, minute] = initial.localTime.split(':').map(Number);
  const form = document.createElement('form');
  form.className = 'dialog-form';
  function list(label, values, selected) {
    const wrapper = document.createElement('label');
    wrapper.textContent = label;
    const select = document.createElement('select');
    select.name = label.toLowerCase();
    select.size = 3;
    for (const [value, text] of values) select.add(new Option(text, value));
    select.value = selected;
    wrapper.append(select);
    return { wrapper, select };
  }
  const range = (start, end, format = String) =>
    Array.from({ length: end - start + 1 }, (_, i) => [start + i, format(start + i)]);
  const pad = (n) => String(n).padStart(2, '0');
  const monthName = new Intl.DateTimeFormat(undefined, { month: 'short' });
  const y = list(
    'Year',
    range(Math.min(1900, year), Math.max(year, new Date().getFullYear() + 5)),
    year,
  );
  const m = list(
    'Month',
    range(1, 12, (n) => monthName.format(new Date(2000, n - 1, 1))),
    month,
  );
  const d = list('Day', [], day);
  const h = list(
    'Hour',
    range(0, 23, (n) => (n % 12 || 12) + (n < 12 ? ' AM' : ' PM')),
    hour,
  );
  const min = list('Minute', range(0, 59, pad), minute);
  function setDays(wanted) {
    const last = new Date(Number(y.select.value), Number(m.select.value), 0).getDate();
    d.select.replaceChildren(...range(1, last).map(([value, text]) => new Option(text, value)));
    d.select.value = Math.min(wanted, last);
  }
  setDays(day);
  y.select.onchange = m.select.onchange = () => setDays(Number(d.select.value));
  const dates = document.createElement('div'),
    times = document.createElement('div');
  dates.className = 'wheel-date';
  times.className = 'wheel-time';
  dates.append(m.wrapper, d.wrapper, y.wrapper);
  times.append(h.wrapper, min.wrapper);
  const hint = document.createElement('p');
  hint.className = 'hint';
  hint.textContent = 'Local time in ' + initial.zone.replaceAll('_', ' ') + '.';
  const error = document.createElement('p');
  error.className = 'error';
  error.setAttribute('role', 'alert');
  const submit = document.createElement('button');
  submit.className = 'primary';
  submit.textContent = 'Set date and time';
  form.append(dates, times, hint, error, submit);
  if (useNow) {
    const now = document.createElement('button');
    now.type = 'button';
    now.className = 'secondary';
    now.textContent = 'Use current time';
    now.onclick = useNow;
    form.append(now);
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const date = [y.select.value, pad(m.select.value), pad(d.select.value)].join('-');
      const time = [pad(h.select.value), pad(min.select.value)].join(':');
      await apply(purchaseTime(date, time, initial.zone, initial.offset));
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
  requestAnimationFrame(() => {
    for (const select of form.querySelectorAll('select'))
      select.selectedOptions[0]?.scrollIntoView({ block: 'nearest' });
  });
  return form;
}
