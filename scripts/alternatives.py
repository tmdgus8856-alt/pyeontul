"""Read current promotion facts from the public secondary listing."""
import hashlib
import re
import unicodedata
from collections import defaultdict
from datetime import date
from urllib.parse import urlsplit

ALTERNATIVES = {
    "CU": "https://pyeondogam.com/promo/cu/",
    "GS25": "https://pyeondogam.com/promo/gs25/",
}
PHOTO_HOSTS = {
    "www.7-eleven.co.kr": "세븐일레븐",
    "static.7-elevenapp.co.kr": "세븐일레븐",
    "msave.emart24.co.kr": "이마트24",
}
PROMOTIONS = {"1+1", "2+1", "3+1", "할인"}


def normalize(name):
    return re.sub(r"[\s)]", "", unicodedata.normalize("NFKC", name).lower())


def collect(store, today, fetch, official_rows):
    url = ALTERNATIVES[store]
    doc = fetch(url)
    heading = doc.xpath("string(//h1)")
    summaries = doc.xpath('//p[contains(.,"공식 기준")]/text()')
    # A redirect can return a valid, current listing for a different store.
    brands = re.findall(r"\b(CU|GS25)\s+공식\s+기준", " ".join(summaries), re.I)
    if (not re.match(rf"^\s*{re.escape(store)}\b", heading, re.I)
            or [brand.upper() for brand in brands] != [store]):
        raise ValueError("Promotion store mismatch")
    period = re.search(r"(\d+)월\s*(\d+)일\s*[~–]\s*(\d+)일", " ".join(summaries))
    confirmed = re.search(r"\((\d+)월\s*(\d+)일 확인\)", " ".join(summaries))
    # The visible dates omit the year. Never relabel a cached annual listing.
    ends = doc.xpath("//@data-promo-month-end")
    if len(ends) != 1:
        raise ValueError("Missing or ambiguous promotion end date")
    end = date.fromisoformat(ends[0])
    if not period or not confirmed or not re.search(rf"(?<!\d){today.month}월", heading):
        raise ValueError("Missing current promotion month or source verification date")
    month, first, last = map(int, period.groups())
    if end != date(today.year, month, last):
        raise ValueError("Promotion year or end date mismatch")
    start = date(end.year, month, first)
    verified = date(today.year, *map(int, confirmed.groups()))
    if not start <= today <= end or not start <= verified <= today:
        raise ValueError("Promotion period or verification date is out of range")

    by_name = defaultdict(dict)
    for product in official_rows:
        if product.get("barcode"):
            by_name[normalize(product["name"])][product["barcode"]] = product
    rows = {}
    items = doc.xpath('//li[contains(concat(" ",normalize-space(@class)," ")," pall-row ")]')
    declared = re.search(r"([\d,]+)개", " ".join(summaries))
    if not declared or len(items) != int(declared[1].replace(",", "")):
        raise ValueError("Source row count does not match the displayed total")

    for item in items:
        name = item.xpath('string(.//*[contains(concat(" ",normalize-space(@class)," ")," pall-pname ")])').strip()
        promo = item.get("data-t")
        promo = "할인" if promo == "세일" else promo
        conditions = item.xpath('string(.//*[contains(concat(" ",normalize-space(@class)," ")," pall-cond ")])').strip()
        if not name or promo not in PROMOTIONS:
            raise ValueError("Unknown product or promotion")
        value = int(item.get("data-p") or 0)
        price = value if value > 0 else None
        # Reuse verified images and codes only when the full name and pack size match.
        key = normalize(name)
        matches = by_name[key]
        match = next(iter(matches.values())) if len(matches) == 1 and re.search(r"\d+(?:ml|g|l|입|개)", key) else {}
        image = match.get("image")
        image_store = match.get("store") if image else None
        if not image:
            photos = item.xpath(".//img/@src")
            if len(photos) == 1:
                address = urlsplit(photos[0])
                if address.scheme == "https" and address.netloc in PHOTO_HOSTS:
                    image = photos[0]
                    image_store = PHOTO_HOSTS[address.netloc]
        code = hashlib.sha256(key.encode()).hexdigest()[:16]
        terms = hashlib.sha256(conditions.encode()).hexdigest()[:8]
        identifier = f"{store.lower()}:{code}:{promo}:{terms}"
        row = {
            "id": identifier, "store": store, "name": name, "promo": promo, "price": price,
            "start": str(start), "end": str(end), "periodBasis": "공개 행사 목록",
            "source": url, "sourceKind": "secondary", "sourceName": "편의점도감",
            "sourceChecked": str(verified), "barcode": match.get("barcode"), "image": image,
            "imageStore": image_store,
            "conditions": conditions or None,
        }
        if identifier in rows and rows[identifier]["price"] != price:
            rows[identifier]["price"] = None
        else:
            rows[identifier] = row

    return list(rows.values()), {
        "url": url, "count": len(rows), "state": "secondary", "sourceName": "편의점도감",
        "sourceChecked": str(verified),
    }
