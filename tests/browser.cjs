const assert = require('node:assert/strict');
const { before, after, beforeEach, afterEach } = require('node:test');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const puppeteer = require('puppeteer-core');

const project = path.resolve(__dirname, '..');
const prefix = '/SplitPayments/';
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown',
};

async function serveApp() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith(prefix)) throw new Error('Unknown path');
      const file = path.resolve(project, url.pathname.slice(prefix.length) || 'index.html');
      if (!file.startsWith(project + path.sep) || !mime[path.extname(file)])
        throw new Error('Unknown file');
      const contents = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] });
      res.end(contents);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, url: 'http://127.0.0.1:' + server.address().port + prefix };
}

class TripPage {
  constructor(page, base, downloads) {
    this.page = page;
    this.base = base;
    this.downloads = downloads;
  }
  async open() {
    await this.page.goto(this.base);
    await this.ready();
  }
  async ready() {
    await this.page.waitForSelector('.log-action');
    await this.page.waitForFunction(() => document.querySelector('#manage').onclick !== null);
  }
  async click(selector) {
    await this.page.locator(selector).click();
  }
  async text(selector) {
    return this.page.$eval(selector, (e) => e.textContent.trim());
  }
  async fill(selector, value) {
    await this.page.locator(selector).fill(value);
  }
  async modalAction(name) {
    await this.page.locator('::-p-aria([role="dialog"]) ::-p-aria(' + name + '[role="button"])').click();
  }
  async closed() {
    await this.page.waitForFunction(() => !document.querySelector('#modal').open);
  }
  async navigate(route) {
    await this.click('[data-nav="' + route + '"]');
    await this.page.waitForSelector('#' + route + '-view:not([hidden])');
  }
  async rename(first, second) {
    await this.click('#manage');
    await this.fill('.name-line:nth-child(1) input', first);
    await this.fill('.name-line:nth-child(2) input', second);
    await this.modalAction('Save people');
    await this.closed();
  }
  async selectPeople(indexes) {
    const chips = await this.page.$$eval('.person', (buttons) =>
      buttons.map((b) => b.getAttribute('aria-pressed') === 'true'),
    );
    for (const [i, selected] of chips.entries()) {
      if (selected !== indexes.includes(i)) await this.click('.person:nth-child(' + (i + 1) + ')');
    }
  }
  async chooseTime(date, time) {
    const [year, month, day] = date.split('-').map(Number);
    const [hour, minute] = time.split(':').map(Number);
    for (const [key, value] of Object.entries({ year, month, day, hour, minute }))
      await this.page.select('dialog select[name="' + key + '"]', String(value));
    await this.modalAction('Set date and time');
  }
  async purchase({ mode = 'shared', people, date, time = '12:00', clue, cost, percent } = {}) {
    if (people) await this.selectPeople(people);
    if (date) {
      await this.click('#purchase-time');
      await this.chooseTime(date, time);
      await this.closed();
    }
    const row = '[data-mode="' + mode + '"] ';
    if (clue !== undefined) await this.fill(row + '[name=clue]', clue);
    if (cost !== undefined) await this.fill(row + '[name=cost]', String(cost));
    if (percent !== undefined) await this.page.select(row + '[name=percent]', String(percent));
    const beforeCount = Number(await this.text('#receipt-count'));
    await this.click(row + '.log-action');
    await this.count(beforeCount + 1);
  }
  async count(expected) {
    await this.page.waitForFunction(
      (n) => Number(document.querySelector('#receipt-count').textContent) === n,
      { polling: 'mutation' },
      expected,
    );
  }
  async downloadFile(trigger) {
    const client = await this.page.browser().target().createCDPSession();
    let timer;
    try {
      await client.send('Browser.setDownloadBehavior', {
        behavior: 'allow',
        browserContextId: this.page.browserContext().id,
        downloadPath: this.downloads,
        eventsEnabled: true,
      });
      const completed = new Promise((resolve, reject) => {
        let download;
        timer = setTimeout(() => reject(new Error('Chrome did not complete the download')), 8000);
        client.once('Browser.downloadWillBegin', (event) => {
          download = event;
        });
        client.on('Browser.downloadProgress', (event) => {
          if (!download || event.guid !== download.guid) return;
          if (event.state === 'canceled') reject(new Error('Download canceled'));
          if (event.state === 'completed')
            resolve(event.filePath || path.join(this.downloads, download.suggestedFilename));
        });
      });
      const [file] = await Promise.all([completed, trigger()]);
      return file;
    } finally {
      clearTimeout(timer);
      await client.detach();
    }
  }
  async download(name, { range, from = 'aside' } = {}) {
    await this.click(from + (range ? ' [data-range]' : ' [data-download]'));
    await this.fill('[name=tripName]', name);
    if (range) {
      const [start, end] = await this.page.$$('dialog input[type=date]');
      await start.evaluate((e, v) => {
        e.value = v;
        e.dispatchEvent(new Event('input', { bubbles: true }));
      }, range[0]);
      await end.evaluate((e, v) => {
        e.value = v;
        e.dispatchEvent(new Event('input', { bubbles: true }));
      }, range[1]);
    }
    const file = await this.downloadFile(() => this.modalAction('Download report'));
    await this.closed();
    return { file: path.basename(file), report: JSON.parse(await fs.readFile(file, 'utf8')) };
  }
  async clipboard(from = 'aside') {
    await this.click(from + ' [data-copy]');
    return this.page.evaluate(() => navigator.clipboard.readText());
  }
}

function browserSuite() {
  const state = {};
  before(async () => {
    Object.assign(state, await serveApp());
    state.browser = await puppeteer.launch({
      ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' }),
      headless: true,
      pipe: true,
      args: ['--disable-background-networking', '--no-first-run'],
    });
  });
  beforeEach(async () => {
    state.context = await state.browser.createBrowserContext();
    state.page = await state.context.newPage();
    state.page.setDefaultTimeout(6000);
    state.errors = [];
    state.page.on('pageerror', (err) => state.errors.push(err.message));
    state.downloads = await fs.mkdtemp(path.join(os.tmpdir(), 'splitlog-download-'));
    await state.page.emulateTimezone('America/Los_Angeles');
    await state.page.setViewport({ width: 1100, height: 800 });
    state.ui = new TripPage(state.page, state.url, state.downloads);
    await state.ui.open();
  });
  afterEach(async () => {
    await state.context?.close();
    if (state.downloads) await fs.rm(state.downloads, { recursive: true, force: true });
    assert.deepEqual(state.errors, []);
  });
  after(async () => {
    await state.browser?.close();
    if (state.server) await new Promise((resolve) => state.server.close(resolve));
  });
  return state;
}
module.exports = { browserSuite, TripPage };
