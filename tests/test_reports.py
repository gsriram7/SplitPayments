"""Exercise the actual reconciliation helper, its CLI, and recipient-visible PDF text."""
import json
import subprocess
import sys
import tempfile
import unittest
from copy import deepcopy
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

from pypdf import PdfReader

SCRIPT = Path(__file__).resolve().parents[1] / "skills/reconcile-splitlog/scripts/make_reports.py"
spec = spec_from_file_location("splitlog_reports", SCRIPT)
reports = module_from_spec(spec)
spec.loader.exec_module(reports)


def participant(key, name, weight=1, placeholder=False):
    return {"id": key, "name": name, "role": "payer" if key == "payer" else "recipient",
            "weight": weight, "placeholder": placeholder}


def entry(key, recipients, payer_weight=1):
    return {"id": key, "split_count": len(recipients) + 1 if payer_weight else 0,
            "participants": [participant("payer", "Me", payer_weight), *recipients]}


class ReportTests(unittest.TestCase):
    def setUp(self):
        self.trip = {"schema": "splitlog.trip.v1", "trip_name": "Harbor Weekend", "payer_id": "payer",
                     "people": [], "entries": [entry("ferry", [participant("r", "Rowan", 65)], 35),
                                              entry("hotel", [participant("j", "Jules")], 0)]}
        self.batch = {"charge_id": "c7", "date": "2026-06-07", "merchant": "Uber",
                      "amount": "47.80", "currency": "USD", "items": [
                          {"item_id": "u1", "entry_id": "ferry", "date": "2026-06-03", "amount": "20.30"},
                          {"item_id": "u2", "entry_id": "hotel", "date": "2026-06-03", "amount": "22.50"},
                          {"item_id": "u3", "excluded_reason": "personal", "date": "2026-06-03", "amount": "5.00"}]}

    def direct(self, entry_id="ferry", amount="20.30", currency="USD"):
        return {"entry_id": entry_id, "charge_id": "c-" + entry_id, "merchant": "Uber",
                "date": "2026-06-03", "amount": amount, "currency": currency}

    def test_separate_delayed_charges_and_verified_batch_agree(self):
        direct = [self.direct(), self.direct("hotel", "22.50")]
        normal = reports.reconcile(self.trip, {"matches": direct})
        grouped = reports.reconcile(self.trip, {"matches": [self.batch]})
        self.assertEqual(normal, grouped)
        items, names = grouped
        self.assertEqual(items["r", "USD"], [("2026-06-03", "Uber", 2030, "13/20", 1319)])
        self.assertEqual(items["j", "USD"], [("2026-06-03", "Uber", 2250, "1", 2250)])
        self.assertEqual(names, {"r": "Rowan", "j": "Jules"})

    def test_currency_minor_units_and_largest_remainder_ties(self):
        for total, weights, shares in [(3002, [1,1,1], [1001,1001,1000]),
                                      (2030, [35,65], [711,1319]), (1, [0,1], [0,1])]:
            self.assertEqual(reports.apportion(total, weights), shares)
            self.assertEqual(sum(shares), total)
        for money, currency, units in [("100", "JPY", 100), ("12.345", "KWD", 12345),
                                       ("1.1234", "CLF", 11234), ("25.40", "USD", 2540)]:
            self.assertEqual(reports.billed_units(money, currency), units)
        self.assertRaises(ValueError, reports.billed_units, "5.01", "JPY")
        self.assertRaises(ValueError, reports.billed_units, "-5.00", "USD")

    def test_unresolved_guests_require_identity_and_deleted_names_use_snapshots(self):
        self.trip["entries"][0]["participants"][1] = participant("guest", "Person-1", 65, True)
        manifest = {"matches": [self.batch]}
        with self.assertRaisesRegex(ValueError, "Resolve participant"):
            reports.reconcile(self.trip, manifest)
        result, names = reports.reconcile(self.trip, {**manifest, "aliases": {"guest": "r"}, "names": {"r": "Rowan"}})
        self.assertEqual(names["r"], "Rowan")
        self.assertEqual(names["j"], "Jules")
        self.assertEqual(result["r","USD"][0][-1], 1319)

    def test_hidden_other_can_resolve_to_a_different_recipient_for_each_purchase(self):
        self.trip["people"] = [{"id": "other", "name": "Other", "placeholder": True, "hidden": True}]
        for row in self.trip["entries"]:
            guest = row["participants"][1]
            guest.update(id=row["id"] + "/other", roster_id="other", name="Other", placeholder=True)
        manifest = {"matches": [self.batch]}
        with self.assertRaisesRegex(ValueError, "Resolve participant"):
            reports.reconcile(self.trip, manifest)
        manifest.update(aliases={"ferry/other": "r", "hotel/other": "j"}, names={"r": "Rowan", "j": "Jules"})
        items, names = reports.reconcile(self.trip, manifest)
        self.assertEqual(names, {"r": "Rowan", "j": "Jules"})
        self.assertEqual(items["r", "USD"][0][-1], 1319)
        self.assertEqual(items["j", "USD"][0][-1], 2250)

    def test_rejects_malformed_or_double_counted_settlements(self):
        invalid = [
            ([dict(self.batch, amount="48.80")], "do not balance"),
            ([self.batch, self.batch], "reused statement"),
            ([self.batch, self.direct()], "reused log"),
            ([self.direct("missing")], "Unknown or reused log"),
            ([dict(self.batch, entry_id="ferry")], "multiple itemized"),
        ]
        for changes, message in [({"currency": "EUR"}, "billed currency"),
                                 ({"item_id": "u1"}, "duplicate receipt"),
                                 ({"excluded_reason": "personal"}, "excluded item")]:
            batch = deepcopy(self.batch)
            batch["items"][1].update(changes)
            invalid.append(([batch], message))
        for matches, message in invalid:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                reports.reconcile(self.trip, {"matches": matches})

    def test_requests_are_grouped_separately_by_billed_currency(self):
        self.trip["entries"].append(entry("snack", [participant("r", "Rowan")]))
        result, _ = reports.reconcile(self.trip, {"matches": [self.direct(), self.direct("snack", "1001", "JPY")]})
        self.assertEqual(set(result), {("r", "USD"), ("r", "JPY")})
        self.assertEqual(result["r", "JPY"][0][-1], 500)

    def test_no_confirmed_matches_produces_no_requests(self):
        rows, people = reports.reconcile(self.trip, {"matches": []})
        self.assertFalse(rows)
        self.assertFalse(people)

    def test_named_itemized_pdfs_and_cli_failure_without_partial_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            trip = work / "trip.json"
            manifest = work / "matches.json"
            self.trip["entries"][0]["location"] = {
                "source": "manual", "place": "Example Pier 17", "maps_url": "https://maps.app.goo.gl/Example123",
            }
            trip.write_text(json.dumps(self.trip))
            def run(folder):
                return subprocess.run([sys.executable, str(SCRIPT), str(trip), str(manifest), str(work / folder)],
                                      text=True, capture_output=True)
            manifest.write_text(json.dumps({"matches": [dict(self.batch, amount="49.00")]}))
            self.assertNotEqual(run("invalid").returncode, 0)
            self.assertFalse((work / "invalid").exists())
            manifest.write_text(json.dumps({"matches": [self.batch]}))
            result = run("pdfs")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("USD 13.19", result.stdout)
            files = sorted((work / "pdfs").glob("*.pdf"))
            self.assertEqual(len(files), 2)
            for pdf, name, total, peer in zip(files, ["Rowan","Jules"], ["13.19","22.50"], ["Jules","Rowan"]):
                reader = PdfReader(pdf)
                text = reader.pages[0].extract_text()
                self.assertIn("Harbor Weekend", reader.metadata.title)
                self.assertIn(name, text)
                self.assertIn("Amount due USD " + total, " ".join(text.split()))
                self.assertIn("2026-06-03", text)
                for omitted in [peer, "47.80", "5.00", "2026-06-07", "Example Pier", "maps.app.goo.gl"]:
                    self.assertNotIn(omitted, text)
            self.assertNotEqual(run("pdfs").returncode, 0)

    def test_multipage_report_preserves_every_item(self):
        items = [("2026-06-02", f"Receipt {i:03}", 110, "1/2", 55) for i in range(85)]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "long.pdf"
            reports.pdfmetrics.registerFont(reports.TTFont("TripFont", str(Path(reports.reportlab_file).parent / "fonts/Vera.ttf")))
            reports.render(path, "Rowan", "USD", items, "Long trip")
            pages = PdfReader(path).pages
            self.assertGreater(len(pages), 1)
            text = "\n".join(page.extract_text() for page in pages)
            for _, merchant, *_ in items:
                self.assertEqual(text.count(merchant), 1)
            self.assertIn("USD 46.75", text)
