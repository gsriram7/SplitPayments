#!/usr/bin/env python3
"""Render recipient PDFs from confirmed matches and the original Splitlog export."""
import argparse
import json
import re
from collections import defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab import __file__ as reportlab_file
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


def require(condition, message):
    if not condition:
        raise ValueError(message)


def currency_places(currency):
    require(re.fullmatch(r"[A-Z]{3}", currency), "Use an uppercase ISO currency code.")
    if currency in "BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split():
        return 0
    if currency in "BHD IQD JOD KWD LYD OMR TND".split():
        return 3
    if currency in ("CLF", "UYW"):
        return 4
    return 2


def apportion(units, weights):
    require(all(type(w) is int and w >= 0 for w in weights) and sum(weights) > 0,
            "Participant weights must be nonnegative integers with a positive sum.")
    total = sum(weights)
    parts = [divmod(units * w, total) for w in weights]
    shares = [base for base, remainder in parts]
    order = sorted(range(len(parts)), key=lambda i: -parts[i][1])
    for i in order[:units - sum(shares)]:
        shares[i] += 1
    return shares


def money(units, currency):
    places = currency_places(currency)
    return f"{currency} {Decimal(units).scaleb(-places):,.{places}f}"


def billed_units(amount, currency):
    value = Decimal(str(amount)).scaleb(currency_places(currency))
    require(value.is_finite() and value > 0 and value == value.to_integral_value(),
            "Use a positive billed amount in currency minor units.")
    return int(value)


def confirmed_items(matches):
    """Yield reimbursable purchases after checking each statement row as a whole."""
    seen_charges = set()
    for charge in matches:
        cid = charge["charge_id"]
        require(cid and cid not in seen_charges, "Missing or reused statement charge ID.")
        seen_charges.add(cid)
        date.fromisoformat(charge["date"])
        merchant, currency = charge["merchant"], charge["currency"]
        require(isinstance(merchant, str) and merchant.strip(), "Missing merchant.")
        total = billed_units(charge["amount"], currency)
        if "items" not in charge:
            yield charge["entry_id"], charge["date"], merchant, currency, total
            continue

        items = charge["items"]
        require("entry_id" not in charge and isinstance(items, list) and len(items) >= 2,
                "A combined charge needs multiple itemized purchases.")
        purchases, item_ids = [], set()
        item_total = 0
        for item in items:
            item_id = item["item_id"]
            require(isinstance(item_id, str) and item_id.strip() and item_id not in item_ids,
                    f"Missing or duplicate receipt line on charge {cid}.")
            item_ids.add(item_id)
            date.fromisoformat(item["date"])
            require(item.get("currency", currency) == currency,
                    f"Item amounts must use the billed currency of charge {cid}.")
            units = billed_units(item["amount"], currency)
            item_total += units
            if "excluded_reason" in item:
                reason = item["excluded_reason"]
                require("entry_id" not in item and isinstance(reason, str) and reason.strip(),
                        "Identify an excluded item by reason only.")
            else:
                purchases.append((item["entry_id"], item["date"], merchant, currency, units))
        require(item_total == total, f"Itemized amounts do not balance to posted charge {cid}.")
        require(purchases, f"No trip purchases on charge {cid}.")
        yield from purchases


def reconcile(trip, manifest):
    require(trip["schema"] == "splitlog.trip.v1", "Unsupported trip format.")
    entries = {r["id"]: r for r in trip["entries"]}
    require(len(entries) == len(trip["entries"]), "Duplicate log ID in trip.")
    roster = {p["id"]: p["name"] for p in trip["people"] if not p["placeholder"]}
    aliases, names = manifest.get("aliases", {}), manifest.get("names", {})
    seen_logs = set()
    reports, recipients = defaultdict(list), {}
    for eid, service_date, merchant, currency, units in confirmed_items(manifest["matches"]):
        require(eid in entries and eid not in seen_logs, "Unknown or reused log ID.")
        seen_logs.add(eid)
        log = entries[eid]
        participants = log["participants"]
        require(participants and participants[0]["id"] == trip["payer_id"]
                and participants[0]["role"] == "payer"
                and all(p["role"] == "recipient" and p["id"] != trip["payer_id"] for p in participants[1:]),
                "Invalid payer or recipient order.")
        require(len(participants) >= 2 and (len(participants) == log["split_count"] or
                (log["split_count"] == 0 and participants[0]["weight"] == 0)), "Invalid split count.")
        weights = [p["weight"] for p in participants]
        shares = apportion(units, weights)
        seen_people = {trip["payer_id"]}
        for person, share in zip(participants[1:], shares[1:]):
            key = aliases.get(person["id"], person["id"])
            require(key not in seen_people, "Two shares resolve to the same person on one charge.")
            seen_people.add(key)
            name = names.get(key) or roster.get(key)
            if not name and not person["placeholder"] and key == person["id"]:
                name = person["name"]
            require(isinstance(name, str) and name.strip(), f"Resolve participant {key} before rendering.")
            require(recipients.setdefault(key, name) == name, f"Resolve conflicting names for {key}.")
            if person["weight"]:
                proportion = str(Fraction(person["weight"], sum(weights)))
                reports[key, currency].append((service_date, merchant, units, proportion, share))
    return reports, recipients


def render(path, name, currency, items, trip_name):
    blue = colors.HexColor("#344ecf")
    ink = colors.HexColor("#252a30")
    body = ParagraphStyle("body", fontName="TripFont", fontSize=10, leading=15, textColor=ink)
    heading = ParagraphStyle("heading", parent=body, fontSize=24, leading=32)
    title = ParagraphStyle("total", parent=body, fontSize=17, leading=23, textColor=blue)
    doc = SimpleDocTemplate(str(path), pagesize=letter, leftMargin=.65*inch, rightMargin=.65*inch,
                            topMargin=.7*inch, bottomMargin=.65*inch, title=f"{trip_name} expenses for {name}")
    def para(value, style=body):
        return Paragraph(escape(str(value)), style)
    story = [para("Splitlog", title), Spacer(1, 12), para(f"{trip_name} expenses for {name}", heading),
             Spacer(1, 8), para("Amount due  " + money(sum(row[-1] for row in items), currency), title),
             Spacer(1, 22)]
    cells = [[para(s) for s in ("Purchase date", "Merchant", "Purchase cost", "Share", "You owe")]]
    for day, merchant, charge, fraction, owed in sorted(items):
        cells.append([para(x) for x in (day, merchant, money(charge, currency), fraction, money(owed, currency))])
    table = Table(cells, colWidths=[76, 156, 100, 64, doc.width - 396], repeatRows=1, hAlign="LEFT")
    table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e8edfe")),
                               ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f7f8f5")]),
                               ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("TOPPADDING", (0, 0), (-1, -1), 7),
                               ("BOTTOMPADDING", (0, 0), (-1, -1), 7)]))
    story.append(table)
    def footer(canvas, document):
        canvas.setFont("TripFont", 9)
        canvas.setFillColor(colors.HexColor("#646862"))
        canvas.drawRightString(letter[0] - .65*inch, .35*inch, f"Page {document.page}")
    doc.build(story, onFirstPage=footer, onLaterPages=footer)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("trip", "confirmed", "output"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--font", type=Path, default=Path(reportlab_file).parent / "fonts" / "Vera.ttf")
    args = parser.parse_args()
    try:
        trip = json.loads(args.trip.read_text(encoding="utf-8"))
        reports, names = reconcile(trip,
                                   json.loads(args.confirmed.read_text(encoding="utf-8")))
        args.output.mkdir(parents=True, exist_ok=True)
        require(not any(args.output.iterdir()), "Choose an empty output directory.")
        pdfmetrics.registerFont(TTFont("TripFont", str(args.font)))
        for index, ((person, currency), items) in enumerate(reports.items(), 1):
            filename = f"recipient-{index:02d}-{currency}.pdf"
            render(args.output / filename, names[person], currency, items, trip.get("trip_name") or "Trip")
            print(f"{names[person]}  {money(sum(row[-1] for row in items), currency)}  {filename}")
        if not reports:
            print("No confirmed recipient amounts to report.")
    except (KeyError, ValueError, OSError, InvalidOperation) as error:
        parser.exit(1, f"Cannot generate reports: {error}\n")


if __name__ == "__main__":
    main()
