const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { browserSuite, TripPage } = require('./browser.cjs');

describe('Trip logging in Chrome', () => {
  const s = browserSuite();
  const shared = '[data-mode=shared] ';
  const full = '[data-mode=full] ';
  const values = (select) => s.page.$eval(select, (e) => [e.value, e.selectedOptions[0].text]);
  const error = () => s.ui.text('dialog .error');
  const close = async () => {
    await s.ui.click('#dismiss');
    await s.ui.closed();
  };
  async function mockMap() {
    await s.page.setRequestInterception(true);
    s.page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.hostname === 'tile.openstreetmap.org') {
        return request.respond({ contentType: 'image/png', body: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64') });
      }
      if (url.hostname === 'photon.komoot.io') {
        return request.respond({
          headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json',
          body: JSON.stringify({ features: [{
            geometry: { type: 'Point', coordinates: [-122.39347, 37.79555] },
            properties: { name: 'Ferry Building', street: 'The Embarcadero', city: 'San Francisco' },
          }] }),
        });
      }
      return request.continue();
    });
  }

  it('saves both one-tap modes immediately and restores their cookies after reload', async () => {
    const { ui, page } = s;
    assert.equal(await page.$$('.payment-row').then((rows) => rows.length), 2);
    assert.equal(await page.$eval('.person', (b) => b.getAttribute('aria-pressed')), 'true');
    assert.deepEqual(await values(shared + 'select'), ['', '50%']);
    assert.equal(await page.$eval(full + 'select', (e) => e.disabled && e.value === '100'), true);
    await ui.purchase();
    await ui.purchase({ mode: 'full', people: [1] });
    await page.reload();
    await ui.ready();
    await ui.count(2);
    const { report } = await ui.download('First day');
    assert.deepEqual(
      report.entries.map((r) => r.split_count),
      [2, 0],
    );
    assert.deepEqual(
      report.entries.map((r) => r.participants[1].name),
      ['Person-1', 'Person-2'],
    );
    assert.deepEqual(
      report.entries.map((r) => r.participants.map((p) => p.weight)),
      [
        [1, 1],
        [0, 1],
      ],
    );
    for (const entry of report.entries) {
      assert.equal(entry.estimated_amount, null);
      assert.equal(entry.merchant_clue, null);
      assert.equal(entry.location, null);
      assert.equal(entry.purchase_time_source, 'automatic');
      assert.equal(entry.recorded_at, entry.purchased_at);
      assert.equal(entry.time_zone, 'America/Los_Angeles');
    }
    assert.notEqual(await ui.text('#started'), '—');
    assert.notEqual(await ui.text('#latest'), '—');
  });

  it('updates rows on selection while preserving separate drafts, percentages and exact equal weights', async () => {
    const { ui, page } = s;
    await ui.rename('Rowan', 'Jules');
    await ui.fill(shared + '[name=clue]', ' Shared lunch ');
    await ui.fill(shared + '[name=cost]', '19.99');
    await ui.fill(full + '[name=clue]', 'Museum');
    const first = await page.$(shared + '.log-action');
    await ui.selectPeople([0, 1]);
    assert.equal(await first.evaluate((e) => e.isConnected), true);
    assert.match(await ui.text(shared + '.action-name'), /Rowan.*Jules/);
    assert.deepEqual(await values(shared + 'select'), ['', '66.67%']);
    await ui.purchase();
    assert.equal(await page.$eval(full + '[name=clue]', (e) => e.value), 'Museum');
    await ui.purchase({ mode: 'full' });
    await page.select(shared + 'select', 'custom');
    await ui.fill('[name=customPercent]', '66.67');
    await ui.modalAction('Set percentage');
    await ui.closed();
    await ui.purchase();
    await ui.purchase({ percent: 0 });
    await ui.purchase({ percent: 100 });
    const { entries } = (await ui.download('Shares')).report;
    assert.equal(entries[0].merchant_clue, 'Shared lunch');
    assert.equal(entries[0].estimated_amount, 19.99);
    assert.deepEqual(
      entries[0].participants.map((p) => p.weight),
      [1, 1, 1],
    );
    assert.deepEqual(
      entries[1].participants.map((p) => p.weight),
      [0, 1, 1],
    );
    assert.equal(entries[1].merchant_clue, 'Museum');
    assert.deepEqual(
      entries.slice(2).map((r) => r.others_owe_percent_override),
      [66.67, 0, 100],
    );
    assert.deepEqual(
      entries[2].participants.map((p) => p.weight),
      [6666, 6667, 6667],
    );
    assert.equal(entries[2].merchant_clue, null);
    assert.deepEqual(await values(shared + 'select'), ['', '66.67%']);
  });

  it('blocks invalid costs and percentages, cancels a custom edit and accepts a corrected value', async () => {
    const { ui, page } = s;
    for (const cost of ['-1', '0.001', '1000000000000000000']) {
      await ui.fill(shared + '[name=cost]', cost);
      await ui.click(shared + '.log-action');
      assert.match(await ui.text(shared + '.row-error'), /nonnegative cost/);
      await ui.count(0);
    }
    await ui.fill(shared + '[name=cost]', '0');
    await page.select(shared + 'select', '65');
    await page.select(shared + 'select', 'custom');
    for (const bad of ['101', '-4', '5.005', '']) {
      await ui.fill('[name=customPercent]', bad);
      await ui.modalAction('Set percentage');
      assert.match(await error(), /0 to 100/);
    }
    await close();
    assert.deepEqual(await values(shared + 'select'), ['65', '65%']);
    await ui.purchase();
    const { entries } = (await ui.download('Corrected')).report;
    assert.equal(entries[0].estimated_amount, 0);
    assert.equal(entries[0].others_owe_percent_override, 65);
  });

  it('adds, renames and deletes people while keeping historical identities and empty-roster defaults', async () => {
    const { ui, page } = s;
    await ui.click('#manage');
    await ui.fill('.name-line:nth-child(1) input', 'Rae');
    await ui.fill('.name-line:nth-child(2) input', ' rae ');
    await ui.modalAction('Save people');
    assert.match(await error(), /distinct name/);
    await ui.fill('.name-line:nth-child(2) input', 'Min');
    await ui.modalAction('Add another person');
    await ui.fill('.name-line:nth-child(3) input', 'Lee');
    await ui.modalAction('Save people');
    await ui.closed();
    await ui.purchase({ people: [0, 2] });
    await ui.click('#manage');
    await ui.fill('.name-line:nth-child(1) input', 'Rachel');
    await ui.click('[aria-label="Delete Lee"]');
    await ui.modalAction('Save people');
    await ui.closed();
    const { report } = await ui.download('Old names');
    assert.deepEqual(
      report.entries[0].participants.slice(1).map((p) => p.name),
      ['Rae', 'Lee'],
    );
    assert.deepEqual(
      report.people.map((p) => p.name),
      ['Rachel', 'Min'],
    );
    assert.equal(report.entries[0].participants[1].id, report.people[0].id);
    await ui.click('#manage');
    await ui.click('[aria-label="Delete Rachel"]');
    await ui.click('[aria-label="Delete Min"]');
    await ui.modalAction('Save people');
    await ui.closed();
    await page.reload();
    await ui.ready();
    const newPeople = (await ui.download('Roster')).report.people;
    assert.deepEqual(
      newPeople.map((p) => p.name),
      ['Person-1', 'Person-2'],
    );
    assert.ok(newPeople.every((p) => p.placeholder && !report.people.some((old) => old.id === p.id)));
  });

  it('logs an empty selection as hidden Other in both modes after naming the saved people', async () => {
    const { ui, page } = s;
    await ui.rename('Rowan', 'Jules');
    await ui.selectPeople([]);
    assert.equal(await ui.text(shared + '.action-name'), 'Split with Other');
    assert.equal(await ui.text(full + '.action-name'), 'Paid for Other');
    await ui.purchase();
    await ui.purchase({ mode: 'full' });
    await page.reload();
    await ui.ready();
    assert.deepEqual(await page.$$eval('.person', chips => chips.map(chip => chip.title)), [
      'Select Rowan for this purchase', 'Select Jules for this purchase',
    ]);
    await ui.click('#manage');
    assert.deepEqual(await page.$$eval('.name-line input', names => names.map(n => n.value)), ['Rowan', 'Jules']);
    await close();
    await ui.navigate('history');
    assert.deepEqual(await page.$$eval('.history-row b', rows => rows.map(r => r.textContent)), ['For Other', 'You + Other']);
    const { report } = await ui.download('Unassigned purchases');
    const hidden = report.people.filter(p => p.hidden);
    assert.deepEqual(hidden, [{ id: 'other', name: 'Other', placeholder: true, hidden: true }]);
    const [split, paid] = report.entries;
    for (const row of report.entries) {
      assert.equal(row.participants.length, 2);
      const recipient = row.participants[1];
      assert.equal(recipient.name, 'Other');
      assert.equal(recipient.roster_id, hidden[0].id);
      assert.equal(recipient.id, row.id + '/other');
      assert.equal(recipient.placeholder, true);
    }
    assert.deepEqual(split.participants.map(p => p.weight), [1, 1]);
    assert.deepEqual(paid.participants.map(p => p.weight), [0, 1]);
  });

  it('supports custom group sizes, entry-specific placeholders and validation against selected people', async () => {
    const { ui } = s;
    await ui.selectPeople([0, 1]);
    await ui.click('#custom');
    for (const bad of ['2', '3.5', '101']) {
      await ui.fill('dialog input[type=number]', bad);
      await ui.modalAction('Set group size');
      assert.match(await error(), /whole group size/);
    }
    await ui.fill('dialog input[type=number]', '4');
    await ui.modalAction('Set group size');
    await ui.closed();
    await ui.purchase();
    await ui.selectPeople([]);
    await ui.click('#custom');
    await ui.fill('dialog input[type=number]', '3');
    await ui.modalAction('Set group size');
    await ui.closed();
    await ui.purchase();
    await ui.purchase();
    const { entries } = (await ui.download('Groups')).report;
    assert.deepEqual(
      entries.map((r) => r.split_count),
      [4, 3, 3],
    );
    assert.deepEqual(
      entries[0].participants.map((p) => p.name),
      ['Me', 'Person-1', 'Person-2', 'Person-3'],
    );
    assert.deepEqual(
      entries[1].participants.map((p) => p.name),
      ['Me', 'Other', 'Person-1'],
    );
    assert.notEqual(entries[1].participants[1].id, entries[2].participants[1].id);
    assert.ok(entries[1].participants.slice(1).every((p) => p.placeholder));
  });

  it('undoes a specific recent purchase and expires the other undo after five seconds', async () => {
    const { ui, page } = s;
    await ui.purchase({ clue: 'First' });
    const before = Date.now();
    await ui.purchase({ clue: 'Second' });
    await ui.click('#notices .toast:first-child button');
    await ui.count(1);
    await page.waitForFunction(() => !document.querySelector('#notices button'), { timeout: 7500 });
    assert.ok(Date.now() - before >= 4950);
    assert.equal((await ui.download('Undo')).report.entries[0].merchant_clue, 'Second');
    await page.reload();
    await ui.ready();
    await ui.count(1);
  });

  it('records and edits purchase-local times across zones, handles clock gaps, and keeps original capture time', async () => {
    const { ui, page } = s;
    await ui.click('#purchase-time');
    await ui.chooseTime('2024-03-10', '02:15');
    assert.match(await error(), /clock change/);
    await ui.modalAction('Use current time');
    await ui.closed();
    await ui.purchase({ date: '2024-02-29', time: '23:58', clue: 'Late meal' });
    await ui.purchase({ date: '2024-03-02', time: '09:15', clue: 'Coffee' });
    const original = (await ui.download('Before edit')).report.entries[0];
    assert.equal(original.purchased_at, '2024-03-01T07:58:00.000Z');
    assert.equal(original.utc_offset_minutes, -480);
    await ui.navigate('history');
    assert.match(await ui.text('.history-row:first-child'), /Coffee/);
    await page.emulateTimezone('Europe/Paris');
    await ui.click('.history-row:last-child button');
    assert.match(await ui.text('dialog .hint'), /Los Angeles/);
    await ui.chooseTime('2024-03-12', '07:15');
    await ui.closed();
    assert.match(await ui.text('.history-row:first-child'), /Late meal/);
    const updated = (await ui.download('After edit', { range: ['2024-03-12', '2024-03-12'] })).report
      .entries;
    assert.equal(updated.length, 1);
    assert.equal(updated[0].recorded_at, original.recorded_at);
    assert.equal(updated[0].purchased_at, '2024-03-12T14:15:00.000Z');
    assert.equal(updated[0].purchase_time_source, 'user_entered');
    assert.equal(updated[0].utc_offset_minutes, -420);
  });

  it('records only explicitly attached device location, clears it after saving, and handles denial', async () => {
    const { ui, page, context, url } = s;
    await mockMap();
    await context.overridePermissions(new URL(url).origin, ['geolocation']);
    await page.setGeolocation({ latitude: 47.60621, longitude: -122.33207, accuracy: 9 });
    async function attach() {
      await ui.click('#location');
      await page.waitForFunction(() =>
        document.querySelector('#location').textContent.includes('Edit location'),
      );
    }
    await attach();
    await ui.click('#location');
    await ui.modalAction('Remove location');
    await ui.purchase();
    await attach();
    await ui.purchase();
    await context.overridePermissions(new URL(url).origin, []);
    await ui.click('#location');
    await page.waitForFunction(() =>
      document.querySelector('#live').textContent.includes('Location unavailable'),
    );
    await ui.purchase();
    assert.deepEqual(
      (await ui.download('Locations')).report.entries.map((e) => e.location),
      [null, { latitude: 47.60621, longitude: -122.33207, accuracy_m: 9 }, null],
    );
  });

  it('saves a place, Maps link, or both for one purchase and restores them in History and JSON', async () => {
    const { ui, page } = s;
    await mockMap();
    const name = 'Harbor Café, Pier 4';
    const shortLink = 'https://maps.app.goo.gl/Example123';
    const placeLink = 'https://www.google.com/maps/place/Harbor+Cafe/';
    await ui.click('#pick-location');
    await ui.modalAction('Save location');
    assert.match(await error(), /Enter a place/);
    await ui.fill('[name=mapsUrl]', 'https://www.google.com.example.org/maps/place/Cafe');
    await ui.modalAction('Save location');
    assert.match(await error(), /Google Maps/);
    await ui.fill('[name=mapsUrl]', '');
    await ui.fill('[name=place]', ' ' + name + ' ');
    await ui.modalAction('Save location');
    await ui.purchase();
    await ui.click('#pick-location');
    await ui.fill('[name=mapsUrl]', shortLink);
    await ui.modalAction('Save location');
    await ui.click('#pick-location');
    assert.equal(await page.$eval('[name=mapsUrl]', (input) => input.value), shortLink);
    await ui.fill('[name=place]', 'Discard this edit');
    await close();
    await ui.purchase({ mode: 'full' });
    await ui.click('#pick-location');
    await ui.fill('[name=place]', name);
    await ui.fill('[name=mapsUrl]', placeLink);
    await ui.modalAction('Save location');
    await ui.purchase();
    await ui.purchase();
    await page.reload();
    await ui.ready();
    await ui.navigate('history');
    assert.match(await ui.text('#history-list'), /Harbor Café, Pier 4/);
    assert.deepEqual(await page.$$eval('#history-list a', (links) => links.map((a) => a.href)),
      [placeLink, shortLink]);
    assert.deepEqual((await ui.download('Manual locations')).report.entries.map((e) => e.location), [
      { source: 'manual', place: name },
      { source: 'manual', maps_url: shortLink },
      { source: 'manual', place: name, maps_url: placeLink },
      null,
    ]);
  });

  it('keeps the requested GPS fix when a purchase is tapped before the device responds', async () => {
    const { ui, page } = s;
    await page.evaluate(() => {
      navigator.geolocation.getCurrentPosition = (success) => { window.finishGps = success; };
    });
    await ui.click('#location');
    await ui.click('[data-mode=shared] .log-action');
    await page.evaluate(() => window.finishGps({
      coords: { latitude: 37.79555, longitude: -122.39347, accuracy: 10 },
    }));
    await ui.count(1);
    const { report } = await ui.download('GPS capture');
    assert.deepEqual(report.entries[0].location, {
      latitude: 37.79555, longitude: -122.39347, accuracy_m: 10,
    });
  });

  it('opens the map on touch hold without requesting GPS, selects a suggestion and drops a separate pin', async () => {
    const { ui, page } = s;
    await mockMap();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.evaluate(() => {
      window.gpsCalls = 0;
      navigator.geolocation.getCurrentPosition = () => { window.gpsCalls++; };
    });
    const control = await page.$('#location');
    const { x, y, width, height } = await control.boundingBox();
    const finger = await page.createCDPSession();
    await finger.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
    });
    await page.waitForSelector('dialog[open] .leaflet-container');
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await finger.detach();
    await ui.fill('[name=place]', 'Ferry Bui');
    await ui.click('.place-results button');
    assert.match(await ui.text('.place-status'), /San Francisco/);
    await ui.modalAction('Save location');
    await ui.purchase();
    await ui.click('#pick-location');
    await page.waitForSelector('.leaflet-container');
    await ui.click('.place-map');
    await page.waitForFunction(() => document.querySelector('.place-status').textContent.startsWith('Pin at'));
    await ui.modalAction('Save location');
    await ui.purchase();
    const { report } = await ui.download('Map selections', { from: '.trip-tools' });
    const [business, pin] = report.entries.map((entry) => entry.location);
    assert.deepEqual(business, { source: 'map', latitude: 37.79555, longitude: -122.39347,
      place: 'Ferry Building', address: 'The Embarcadero, San Francisco' });
    assert.equal(pin.source, 'map');
    assert.ok(Number.isFinite(pin.latitude) && Number.isFinite(pin.longitude));
    assert.equal(pin.place, undefined);
    assert.equal(await page.evaluate(() => window.gpsCalls), 0);
  });

  it('validates report names, inclusive date windows and empty reports, and downloads the skill', async () => {
    const { ui, page } = s;
    await ui.navigate('reports');
    await ui.click('#reports-view [data-download]');
    await ui.modalAction('Download report');
    assert.match(await error(), /trip name/);
    await ui.fill('[name=tripName]', '   ');
    await ui.modalAction('Download report');
    assert.match(await error(), /trip name/);
    await ui.fill('[name=tripName]', 'Empty');
    await ui.modalAction('Download report');
    assert.match(await error(), /Log a purchase/);
    await close();
    await ui.navigate('log');
    await ui.purchase({ date: '2026-06-01' });
    await ui.purchase({ date: '2026-06-02' });
    await ui.navigate('reports');
    await ui.click('#reports-view [data-range]');
    await ui.fill('[name=tripName]', 'Dates');
    async function dates(start, end) {
      await page.$$eval(
        'dialog [type=date]',
        (inputs, vals) =>
          inputs.forEach((e, i) => {
            e.value = vals[i];
            e.dispatchEvent(new Event('input', { bubbles: true }));
          }),
        [start, end],
      );
      await ui.modalAction('Download report');
    }
    await dates('2026-06-03', '2026-06-01');
    assert.match(await error(), /end date/);
    await dates('2026-06-03', '2026-06-03');
    assert.match(await error(), /No purchases/);
    await close();
    const { report, file } = await ui.download('Harbor / day', {
      from: '#reports-view',
      range: ['2026-06-02', '2026-06-02'],
    });
    assert.equal(report.trip_name, 'Harbor / day');
    assert.ok(!file.includes('/'));
    assert.equal(report.entries.length, 1);
    assert.equal(report.entries[0].local_date, '2026-06-02');
    assert.deepEqual(report.date_window, { start: '2026-06-02', end: '2026-06-02', inclusive: true });
    const skill = await ui.downloadFile(() => ui.click('.skill-link'));
    assert.equal(path.basename(skill), 'SKILL.md');
    assert.match(await fs.readFile(skill, 'utf8'), /name: reconcile-splitlog/);
  });

  it('offers a selectable matching prompt if programmatic clipboard copy is unavailable', async () => {
    const { page, ui } = s;
    // Simulate both clipboard mechanisms being unavailable; exercise the real fallback UI.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      document.execCommand = () => false;
    });
    await ui.navigate('reports');
    await ui.click('#reports-view [data-copy]');
    const text = await page.$eval('dialog textarea', (e) => ({
      value: e.value,
      readOnly: e.readOnly,
      start: e.selectionStart,
      end: e.selectionEnd,
    }));
    assert.equal(text.value, (await import('../ledger.js')).prompt);
    assert.equal(text.readOnly, true);
    assert.equal(text.start, 0);
    assert.equal(text.end, text.value.length);
  });

  it('cancels reset, clears only transactions, and opens a separate roster editor on request', async () => {
    const { ui, page } = s;
    await ui.rename('Rowan', 'Jules');
    await ui.purchase();
    await ui.click('#reset');
    await close();
    await ui.count(1);
    await ui.click('#reset');
    await ui.modalAction('Reset logs');
    await ui.closed();
    await ui.count(0);
    await ui.purchase();
    await ui.click('#reset');
    await ui.modalAction('Reset logs and edit people');
    await page.waitForFunction(
      () => document.querySelector('#modal-title').textContent === 'Edit people',
    );
    assert.deepEqual(await page.$$eval('.name-line input', (names) => names.map((e) => e.value)), [
      'Rowan',
      'Jules',
    ]);
    await ui.click('[aria-label="Delete Jules"]');
    await ui.modalAction('Save people');
    await ui.closed();
    await page.reload();
    await ui.ready();
    await ui.count(0);
    assert.deepEqual(await page.$$eval('.person', (xs) => xs.map((e) => e.title)), [
      'Select Rowan for this purchase',
    ]);
    await ui.navigate('history');
    assert.match(await ui.text('#history-list'), /No purchases/);
  });

  it('fits the quick log in phone portrait, landscape and desktop viewports', async () => {
    const { page } = s;
    for (const [width, height] of [
      [320, 568],
      [375, 667],
      [390, 844],
      [560, 375],
      [667, 375],
      [844, 390],
      [756, 822],
      [1024, 768],
      [1280, 720],
      [1440, 900],
    ]) {
      await page.setViewport({ width, height, isMobile: width < 700, hasTouch: width < 700 });
      await s.ui.ready();
      // System fonts vary between macOS and Linux. Exercise a wider fallback on both.
      for (const font of ['', 'Verdana, "DejaVu Sans", sans-serif']) {
        const dims = await page.evaluate((font) => {
          const root = document.documentElement;
          root.style.setProperty('--sans', font);
          return [root.scrollWidth, root.scrollHeight];
        }, font);
        assert.deepEqual(
          dims,
          [width, height],
          `Quick log overflow at ${width} × ${height} with ${font || 'default font'}`,
        );
      }
    }
  });

  it('records a purchase, undoes it, and downloads a replacement from a touch viewport', async () => {
    const { ui, page } = s;
    await page.setViewport({
      width: 375,
      height: 667,
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2,
    });
    await ui.ready();
    await page.tap(full + '.log-action');
    await ui.count(1);
    await page.tap('#notices button');
    await ui.count(0);
    await page.tap('.person:nth-child(2)');
    await page.tap(shared + '.log-action');
    await ui.count(1);
    const { report } = await ui.download('Phone log');
    assert.equal(report.entries[0].split_count, 3);
    assert.deepEqual(
      report.entries[0].participants.map((p) => p.weight),
      [1, 1, 1],
    );
  });

  it('keeps simultaneous saves from two tabs and detects a stale roster edit', async () => {
    const { ui, context, url, downloads, page } = s;
    const otherPage = await context.newPage();
    const other = new TripPage(otherPage, url, downloads);
    await other.open();
    await Promise.all([
      page.evaluate(() => document.querySelector('.log-action').click()),
      otherPage.evaluate(() => document.querySelector('.log-action').click()),
    ]);
    await ui.count(2);
    await other.count(2);
    await page.bringToFront();
    await ui.click('#manage');
    await otherPage.bringToFront();
    await other.rename('Ari', 'Quinn');
    await page.bringToFront();
    await ui.fill('.name-line input', 'Old draft');
    await ui.modalAction('Save people');
    await page.waitForFunction(() =>
      document.querySelector('dialog .error').textContent.includes('changed in another tab'),
    );
    await close();
    assert.equal((await ui.download('Two tabs')).report.people[0].name, 'Ari');
  });

  it('reloads a multi-cookie trip and surfaces a refused cookie write without claiming a save', async () => {
    const { page, ui } = s;
    // Bulk setup uses production storage functions; reload and download go through the UI.
    await page.evaluate(async () => {
      const store = await import('./store.js'),
        ledger = await import('./ledger.js');
      const [person] = store.readTrip().people;
      await store.change(() => {
        for (let i = 0; i < 150; i++)
          store.addEntry(
            ledger.makeEntry(2, [person], { clue: 'Receipt ' + i, amount: i, percentBP: null }),
          );
      });
    });
    await page.reload();
    await ui.ready();
    await ui.count(150);
    const { report } = await ui.download('Long trip');
    assert.equal(new Set(report.entries.map((e) => e.id)).size, 150);
    const vault = await page.$eval('#vault', (f) => ({
      bytes: f.contentDocument.cookie.length,
      root: document.cookie,
      controlled: !!f.contentWindow.navigator.serviceWorker.controller,
    }));
    assert.ok(vault.bytes > 16000 && vault.controlled);
    assert.doesNotMatch(vault.root, /splitlog_/);
    await page.$eval('#vault', (f) => {
      const doc = f.contentDocument;
      const existing = doc.cookie;
      Object.defineProperty(doc, 'cookie', { get: () => existing, set: () => {} });
    });
    await ui.click(shared + '.log-action');
    await page.waitForFunction(() =>
      document.querySelector('.row-error').textContent.includes('could not save'),
    );
    await ui.count(150);
  });
});
