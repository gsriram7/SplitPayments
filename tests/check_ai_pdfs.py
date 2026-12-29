"""Verify the independent AI's final Harbor Weekend PDFs against the synthetic trip."""
import argparse
from decimal import Decimal
from pathlib import Path
import re

from pypdf import PdfReader


def check(folder):
    files = list(folder.glob("*.pdf"))
    if len(files) != 2:
        raise ValueError(f"Expected two recipient PDFs, found {len(files)}")
    # Each tuple is (final purchase cost, recipient share). Totals are computed
    # from the confirmed itemization, independent of the AI and the PDF helper.
    expected = {"Rowan": [("30.02", "10.01"), ("18.01", "9.00"), ("20.30", "13.19")],
                "Jules": [("30.02", "10.00"), ("12.91", "12.91"), ("24.25", "24.25"), ("22.50", "22.50")]}
    verified = set()
    for file in files:
        text = "\n".join(p.extract_text() for p in PdfReader(file).pages)
        recipients = [name for name in expected if name.casefold() in text.casefold()]
        if len(recipients) != 1 or recipients[0] in verified:
            raise ValueError(f"{file.name} must identify exactly one distinct recipient")
        name = recipients[0]
        amounts = set(re.findall(r"(?<![\d.])\d+\.\d{2}(?!\d)", text))
        items = expected[name]
        due = sum(Decimal(owed) for _, owed in items)
        required = {value for item in items for value in item} | {str(due)}
        other_amounts = {value for peer, rows in expected.items() if peer != name for row in rows for value in row}
        excluded = (other_amounts - required) | {"47.80", "5.00", "7.15", "7.17", "68.31", "100.00"}
        if required - amounts or amounts & excluded:
            raise ValueError(f"{file.name}: missing {required - amounts}, unexpected {amounts & excluded}")
        for heading in ["Harbor Weekend", "Harbor Table", "Uber"]:
            if heading.casefold() not in text.casefold():
                raise ValueError(f"{file.name}: missing {heading}")
        if "Bean Station" in text or "Personal Grocery" in text:
            raise ValueError(f"{file.name}: unresolved or private merchant was included")
        verified.add(name)
        print(f"{name}: {len(items)} confirmed purchases, USD {due}, recipient-only PDF verified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    check(parser.parse_args().folder)
