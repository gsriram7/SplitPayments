# Splitlog

A one-tap trip payment log for GitHub Pages. The cardholder pays every charge. Select the people involved, then tap **Split with** or **Paid for** to log a purchase. Each row has its own optional estimated total cost in USD and merchant clue. Shared purchases default to equal shares. The percentage picker starts at the equal share. Scroll to a whole percentage or choose **Custom…** for up to two decimal places. You can change the combined percentage others owe or use **Group size** to include unnamed people. Paid-for purchases give the recipients the full charge. Each save has a five-second undo.

Clear all selected people to log a purchase for **Other**. Other appears in the purchase history and report, and stays hidden in the people picker and editor. During reconciliation you can identify the actual recipient for each purchase.

**Now · Edit date/time** opens scrollable date and time lists. A manual time applies to the next purchase. You can also correct the purchase time from **History**. Reports preserve the original logging time and use the purchase’s local date for date-range filtering.

Tap **Add location** for device GPS. Press and hold it, or tap its arrow, to search businesses as you type and select a result or drop a pin on the map. You can also save a typed place or paste a Google Maps link. The picker uses Photon for place search and OpenStreetMap for map tiles, with no API key. Search queries go to Photon when you type, and opening the map requests tiles for the displayed area. The location applies to the next purchase. You can review it in **History** and in the trip JSON.

## Run locally

From the repository root, run `python3 -m http.server 8000 --bind 127.0.0.1` and open <http://127.0.0.1:8000/>. The app uses static HTML, CSS, and JavaScript. Serve it over localhost or HTTPS for cookies, optional geolocation, and clipboard access.

## Host on GitHub Pages

Push the files to `main` in `gsriram7/SplitPayments`. In **Settings → Pages**, select **Deploy from a branch**, **main**, and **/ (root)**. The site will be available at <https://gsriram7.github.io/SplitPayments/> after the Pages deployment completes.

Trip entries and names are stored in first-party cookies scoped to this project's cookie vault. A narrowly scoped service worker serves the empty vault document on your device. Normal page requests do not carry the trip log. Browser storage limits, cookie expiry, clearing site data, or private browsing can remove entries. Download the JSON before resetting a trip or changing devices. **Reset logs** clears the transactions and keeps saved people. Choose **Reset logs and edit people** to open the roster afterward. Saving a roster edit never changes the participant snapshots in previous purchases.

## Reconcile a trip

Download the whole trip or an inclusive local-date range. Both exports ask for a trip name, which appears in the JSON filename, report content, and recipient PDFs. Tap **Copy AI prompt**, paste it into an AI chat, then attach the JSON and Chase transaction summary in the next message.

For a reusable Codex workflow, copy the entire [reconcile-splitlog skill](skills/reconcile-splitlog) into your skills directory. Its PDF helper uses Python 3.10+ and ReportLab (`python3 -m pip install reportlab`). The skill checks ambiguous matches, calculates requests from confirmed posted charges, and generates a separate itemized PDF for each recipient and currency.

## Automated tests

GitHub Actions runs the browser and PDF tests on each push and pull request. See the [test runs](https://github.com/gsriram7/SplitPayments/actions/workflows/tests.yml).

Use Node 22.12 or later, an installed Chrome browser, and Python 3.10 or later. The browser tests start their own loopback server at the GitHub Pages project path and use disposable Chrome profiles. Set `CHROME_BIN` if Chrome is installed outside its standard location.

```sh
npm ci
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r tests/requirements.txt
npm test
```

Run `npm run test:browser` or `npm run test:pdf` to run a suite separately. The fixtures contain synthetic purchases and people.

### Repeat the AI check

Set `SPLITLOG_AI_ARTIFACT_DIR` to a fresh directory when running `npm run test:browser`. The tests save the prompt from the clipboard, the JSON downloaded through the site, and a synthetic Chase CSV.

1. Give a fresh Codex test agent the contents of `prompt.txt`. After it asks for the uploads, supply `trip.json` and `chase.csv`. For Harbor Weekend, confirm the account bills in USD.
2. When asked about the combined Uber charge, confirm the ferry-terminal ride was $20.30, the ferry-to-hotel ride was $22.50, and a personal ride was $5.00. Leave the two possible coffee charges unresolved.
3. Ask for separate PDFs, then run `python3 tests/check_ai_pdfs.py <folder-with-final-pdfs>` to check the recipient totals and exclusions.
4. The `currency/` subdirectory contains an independent trip with an unspecified billing currency. Give its prompt and files to an agent in the same two steps. Confirm CAD when asked. Taylor’s final share is CAD 9.12.

The live agent run is separate from `npm test`. The automated suite runs locally with synthetic data.
