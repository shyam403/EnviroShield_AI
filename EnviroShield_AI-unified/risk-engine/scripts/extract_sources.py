"""Extract text from downloaded official PDF sources and record file hashes.

Requires: pypdf
Run from risk-engine/:  .venv/Scripts/python.exe scripts/extract_sources.py
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parents[1]
SOURCE_DIR = ROOT / "sources"
TEXT_DIR = SOURCE_DIR / "text"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    TEXT_DIR.mkdir(parents=True, exist_ok=True)
    manifest = []
    for pdf_path in sorted(SOURCE_DIR.glob("*.pdf")):
        reader = PdfReader(pdf_path)
        text_parts = []
        for number, page in enumerate(reader.pages, start=1):
            text_parts.append(f"\n===== PAGE {number} =====\n")
            text_parts.append(page.extract_text() or "")
        text_path = TEXT_DIR / f"{pdf_path.stem}.txt"
        text_path.write_text("".join(text_parts), encoding="utf-8")
        manifest.append(
            {
                "file": pdf_path.name,
                "bytes": pdf_path.stat().st_size,
                "pages": len(reader.pages),
                "sha256": sha256(pdf_path),
            }
        )
        print(f"{pdf_path.name}: {len(reader.pages)} pages")
    (SOURCE_DIR / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
