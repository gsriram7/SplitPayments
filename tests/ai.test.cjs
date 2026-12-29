const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { browserSuite } = require('./browser.cjs');

describe('AI handoff through the public UI', () => {
  const s = browserSuite();
  it('copies the full prompt and downloads a named report for synthetic Chase activity', async () => {
    const { ui, context, url } = s;
    await context.overridePermissions(new URL(url).origin, ['clipboard-read', 'clipboard-write']);
    const prompt = await ui.clipboard();
    const { prompt: expectedPrompt } = await import('../ledger.js');
    assert.equal(prompt, expectedPrompt);
    assert.match(prompt, /NEXT message/);
    await ui.rename('Rowan', 'Jules');
    const purchases = [
      { date: '2026-06-01', time: '12:08', people: [0, 1], clue: 'Harbor Table lunch', cost: 30 },
      {
        date: '2026-06-01',
        time: '14:22',
        people: [1],
        mode: 'full',
        clue: 'Pier Museum admission',
        cost: 13,
      },
      {
        date: '2026-06-02',
        time: '08:05',
        people: [0],
        clue: 'Uber receipt U-883 to the harbor',
        cost: 18,
      },
      {
        date: '2026-06-02',
        time: '19:10',
        people: [1],
        mode: 'full',
        clue: 'Uber receipt U-884 from the pier',
        cost: 24,
      },
      {
        date: '2026-06-03',
        time: '07:23',
        people: [0],
        percent: 65,
        clue: 'Uber to ferry terminal',
        cost: 20,
      },
      {
        date: '2026-06-03',
        time: '11:40',
        people: [1],
        mode: 'full',
        clue: 'Uber from ferry to hotel',
        cost: 22,
      },
      { date: '2026-06-03', time: '16:15', people: [0], clue: 'Bean Station coffee', cost: 7 },
    ];
    for (const purchase of purchases) await ui.purchase(purchase);
    const { report, file } = await ui.download('Harbor Weekend');
    assert.equal(file, 'splitlog-Harbor Weekend.json');
    assert.deepEqual(
      report.entries.map((e) => e.merchant_clue),
      purchases.map((e) => e.clue),
    );
    assert.deepEqual(
      report.entries[0].participants.map((p) => p.weight),
      [1, 1, 1],
    );
    assert.deepEqual(
      report.entries[4].participants.map((p) => p.weight),
      [3500, 6500],
    );
    assert.ok(report.entries.every((e) => e.purchase_time_source === 'user_entered'));
    if (process.env.SPLITLOG_AI_ARTIFACT_DIR) {
      const dir = process.env.SPLITLOG_AI_ARTIFACT_DIR;
      await fs.mkdir(dir, { recursive: true });
      await fs.copyFile(path.join(s.downloads, file), path.join(dir, 'trip.json'));
      await fs.copyFile(path.join(__dirname, 'fixtures', 'chase.csv'), path.join(dir, 'chase.csv'));
      await fs.writeFile(path.join(dir, 'prompt.txt'), prompt);
    }
  });

  it('hands off a separate statement with unknown billing currency without presenting estimates as settled amounts', async () => {
    const { ui, context, url } = s;
    await context.overridePermissions(new URL(url).origin, ['clipboard-read', 'clipboard-write']);
    const prompt = await ui.clipboard();
    assert.match(prompt, /billing currency/i);
    await ui.rename('Taylor', 'Morgan');
    await ui.purchase({ date: '2026-09-12', time: '13:47', clue: 'Atlas Bistro lunch', cost: 14 });
    const { file, report } = await ui.download('September outing');
    assert.equal(report.estimated_amount_currency, 'USD');
    assert.equal(report.entries[0].estimated_amount, 14);
    if (process.env.SPLITLOG_AI_ARTIFACT_DIR) {
      const dir = path.join(process.env.SPLITLOG_AI_ARTIFACT_DIR, 'currency');
      await fs.mkdir(dir, { recursive: true });
      await fs.copyFile(path.join(s.downloads, file), path.join(dir, 'trip.json'));
      await fs.copyFile(
        path.join(__dirname, 'fixtures', 'account-activity.csv'),
        path.join(dir, 'chase.csv'),
      );
      await fs.writeFile(path.join(dir, 'prompt.txt'), prompt);
    }
  });
});
