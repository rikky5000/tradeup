"""Hämtar Pirateswap-priser från CS2Cap och krypterar dem till site/ps-cs2cap.json.

CS2Caps villkor tillåter inte vidarespridning av rådatan, och kalkylatorn är
publik. Därför krypteras priserna (AES-256-GCM, nyckel via PBKDF2-SHA256 från
ett lösenord) och dekrypteras först i användarens webbläsare.

Miljövariabler (GitHub Secrets):
  CS2C_API_KEY  CS2Cap-nyckeln
  TU_PASSWORD   lösenordet som kalkylatorn frågar efter

Gratisnivån ger 1 000 anrop/månad och 100 priser per anrop. En full hämtning
av Pirateswap är ~95 anrop, så skriptet hämtar nytt högst var --max-age-hours
och återanvänder annars den publicerade filen.

  python scripts/fetch_cs2cap.py --skins site/data.json --out site/ps-cs2cap.json \
      --reuse https://rikky5000.github.io/tradeup/ps-cs2cap.json
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

API = "https://api.cs2c.app/v1/prices"
PAGE = 100  # gratisnivåns tak per anrop
PBKDF2_ITERATIONS = 310_000
FORMAT = 1
WEARS = ["Factory New", "Minimal Wear", "Field-Tested", "Well-Worn", "Battle-Scarred"]


def wanted_names(skins: list[dict]) -> set[str]:
    names = set()
    for s in skins:
        for w in WEARS:
            names.add(f"{s['name']} ({w})")
            if s.get("stattrak"):
                names.add(f"StatTrak™ {s['name']} ({w})")
            if s.get("souvenir"):
                names.add(f"Souvenir {s['name']} ({w})")
    return names


def get(url: str, key: str) -> tuple[int, dict | None]:
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {key}", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, None


def fetch_pirateswap(key: str, wanted: set[str], max_pages: int, delay: float) -> dict[str, float]:
    """Bläddrar igenom alla Pirateswap-priser och behåller dina skins (USD, kontantpris)."""
    prices: dict[str, float] = {}
    for page in range(max_pages):
        params = {"providers": "pirateswap", "currency": "USD", "limit": PAGE,
                  "offset": page * PAGE, "exclude_stale": "true"}
        status, data = get(f"{API}?{urllib.parse.urlencode(params)}", key)
        if status == 429:
            print("CS2Cap: anropsgränsen nådd (429) – avbryter", file=sys.stderr)
            raise SystemExit(2)
        if status != 200 or data is None:
            raise RuntimeError(f"CS2Cap svarade {status} på sida {page}")
        for it in data.get("items") or []:
            name = it.get("market_hash_name")
            try:
                p = float(it.get("lowest_ask_decimal"))
            except (TypeError, ValueError):
                continue
            if name in wanted and p > 0:
                prices[name] = min(p, prices.get(name, float("inf")))
        if page % 10 == 0:
            print(f"  sida {page}, {len(prices)} av dina priser hittills")
        if not (data.get("pagination") or {}).get("has_next"):
            print(f"CS2Cap: klart efter {page + 1} anrop")
            break
        time.sleep(delay)
    else:
        print(f"CS2Cap: stannade vid max {max_pages} sidor")
    return prices


def encrypt(payload: dict, password: str) -> dict:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

    salt, iv = os.urandom(16), os.urandom(12)
    key = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt,
                     iterations=PBKDF2_ITERATIONS).derive(password.encode())
    ct = AESGCM(key).encrypt(iv, json.dumps(payload, separators=(",", ":")).encode(), None)
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return {"format": FORMAT, "updated": payload["updated"], "kdf": "PBKDF2-SHA256",
            "iterations": PBKDF2_ITERATIONS, "salt": b64(salt), "iv": b64(iv), "ct": b64(ct)}


def reuse(url: str, out: str, max_age_hours: float) -> bool:
    """Återanvänd publicerad fil om den är färsk nog (sparar anrop)."""
    try:
        with urllib.request.urlopen(url, timeout=30) as r:
            old = json.load(r)
    except Exception as e:  # noqa: BLE001
        print(f"ingen publicerad CS2Cap-fil att återanvända ({e})")
        return False
    if old.get("format") != FORMAT or "ct" not in old:
        return False
    hours = (datetime.now(timezone.utc) - datetime.fromisoformat(old["updated"])) / timedelta(hours=1)
    if hours > max_age_hours:
        print(f"publicerad CS2Cap-fil är {hours:.0f} timmar gammal – hämtar nytt")
        return False
    Path(out).write_text(json.dumps(old), encoding="utf-8")
    print(f"återanvände CS2Cap-priser från {old['updated']}")
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--skins", default="site/data.json")
    ap.add_argument("--out", default="site/ps-cs2cap.json")
    ap.add_argument("--reuse", metavar="URL")
    ap.add_argument("--max-age-hours", type=float, default=70)
    ap.add_argument("--max-pages", type=int, default=150)
    ap.add_argument("--delay", type=float, default=3.5)  # gratis: 20 anrop/min
    args = ap.parse_args()

    key, password = os.environ.get("CS2C_API_KEY"), os.environ.get("TU_PASSWORD")
    if not key or not password:
        print("CS2C_API_KEY eller TU_PASSWORD saknas – hoppar över CS2Cap")
        return 0
    if args.reuse and reuse(args.reuse, args.out, args.max_age_hours):
        return 0

    skins = json.loads(Path(args.skins).read_text(encoding="utf-8"))["skins"]
    try:
        prices = fetch_pirateswap(key, wanted_names(skins), args.max_pages, args.delay)
    except (Exception, SystemExit) as e:  # noqa: BLE001 - CS2Cap får aldrig stoppa publiceringen
        print(f"CS2Cap-hämtningen misslyckades ({e}) – behåller förra versionen", file=sys.stderr)
        prices = {}
    print(f"Pirateswap-priser för dina skins: {len(prices)}")
    if not prices:
        # Hellre gamla priser än inga: behåll den publicerade filen oavsett ålder.
        if args.reuse:
            reuse(args.reuse, args.out, float("inf"))
        return 0
    payload = {"updated": datetime.now(timezone.utc).isoformat(timespec="minutes"),
               "source": "CS2Cap (Pirateswap, lägsta kontantpris, USD)",
               "prices": dict(sorted(prices.items()))}
    Path(args.out).write_text(json.dumps(encrypt(payload, password)), encoding="utf-8")
    print(f"skrev krypterad {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
