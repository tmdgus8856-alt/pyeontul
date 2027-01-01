"""Refresh published promotion records from the official storefront."""
import calendar
import gzip
import hashlib
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from lxml import html
from lxml.etree import ParserError

from alternatives import ALTERNATIVES, collect

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    "CU": "https://cu.bgfretail.com/event/plus.do?category=event&depth2=1",
    "GS25": "https://www.gsretail.com/brand/gs25",
    "세븐일레븐": "https://www.7-eleven.co.kr/product/presentList.asp",
    "이마트24": "https://emart24.co.kr/goods/event",
}
SEOUL = ZoneInfo("Asia/Seoul")
SEVEN_PROMOTIONS = ("1+1", "2+1", "증정", "할인")


def fetch(url):
    for attempt in range(3):
        try:
            with urlopen(Request(url, headers={"User-Agent": "Pyeonteol catalog refresh"}), timeout=20) as response:
                return html.fromstring(response.read().decode("utf-8"))
        except (OSError, ParserError, UnicodeDecodeError) as exc:
            if attempt == 2 and not isinstance(exc, OSError):
                raise ValueError("Unreadable promotion response") from exc
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def elements(node, cls, tag="*"):
    return node.xpath(f'.//{tag}[contains(concat(" ",normalize-space(@class)," ")," {cls} ")]')


def amount(node, cls):
    matches = elements(node, cls)
    return int(re.sub(r"\D", "", matches[0].text_content())) if matches else None


def emart_page_counts(doc):
    script = " ".join(doc.xpath("//script/text()"))
    values = []
    for field in ("totalCount", "pageLength"):
        match = re.search(rf'\bconst\s+{field}\s*=\s*["\']?(\d+)["\']?\s*;', script)
        if not match or not int(match[1]):
            raise ValueError(f"Missing or empty Emart {field}")
        values.append(int(match[1]))
    return tuple(values)


def collect_emart(now, pool):
    source = SOURCES["이마트24"]
    end = now.date().replace(day=calendar.monthrange(now.year, now.month)[1])
    url, rows, seen, page = source, {}, set(), 1
    pending = {}
    expected = None
    while url:
        doc = pending.pop(page).result() if page in pending else fetch(url)
        counts = emart_page_counts(doc)
        if expected is not None and counts != expected:
            raise ValueError("Emart totals changed during collection")
        expected = counts
        total, size = counts
        # Official totals count cards before duplicate SKU removal.
        cards = elements(doc, "itemWrap")
        if len(cards) != min(size, total - (page - 1) * size):
            raise ValueError(f"Incomplete Emart page {page}")
        if not cards:
            raise ValueError(f"No promotion cards on page {page}")
        page_ids = []
        for card in cards:
            name = elements(card, "itemtitle")[0].text_content().strip()
            promo = re.sub(r"\s+", "", elements(card, "floatR")[0].text_content())
            promo = {"세일": "할인"}.get(promo, promo)
            price = amount(card, "price")
            if not name or not price or promo not in {"1+1", "2+1", "3+1", "할인", "골라담기"}:
                raise ValueError(f"Unexpected promotion on page {page}: {name} / {promo}")
            images = card.xpath('.//div[@class="itemSpImg"]/img/@src')
            image = urljoin(source, images[0]) if images else None
            barcode = re.search(r"/(\d{13})\.[^.]+$", urlsplit(image or "").path)
            sku = barcode[1] if barcode else hashlib.sha256(name.encode()).hexdigest()[:20]
            identifier = f"emart24:{sku}:{promo}"
            row = {
                "id": identifier, "store": "이마트24", "name": name, "price": price,
                "originalPrice": amount(card, "priceOff"), "promo": promo, "image": image,
                "barcode": barcode[1] if barcode else None, "source": url,
                "start": str(now.date().replace(day=1)), "end": str(end),
                "periodBasis": "공식 월간 목록",
            }
            rows.setdefault(identifier, row)
            page_ids.append(identifier)
        signature = tuple(page_ids)
        if signature in seen:
            raise ValueError(f"Repeated promotion page {page}")
        seen.add(signature)
        for link in doc.xpath('//a[@href]/@href'):
            address = urlsplit(link)
            number = parse_qs(address.query).get("page", ["0"])[0]
            if address.path != "/goods/event" or address.netloc or not number.isdigit():
                continue
            number = int(number)
            if page < number <= page + 10 and number not in pending:
                pending[number] = pool.submit(fetch, urljoin(source, link))
        next_links = [link for node in elements(doc, "next") for link in node.xpath("./a/@href")
                      if parse_qs(urlsplit(link).query).get("page") == [str(page + 1)]
                      and urlsplit(urljoin(source, link)).netloc == urlsplit(source).netloc]
        if not next_links:
            higher_pages = [link for link in doc.xpath('//a[@href]/@href')
                            if urlsplit(link).path == '/goods/event'
                            and int(parse_qs(urlsplit(link).query).get("page", ["0"])[0]) > page]
            if higher_pages or page * size < total:
                raise ValueError(f"Missing next page after page {page}")
            break
        if page >= 500:
            raise ValueError("Unexpectedly long pagination")
        url = urljoin(source, next_links[0])
        page += 1
        print(f"Fetching page {page}", flush=True)
        time.sleep(.25)
    return list(rows.values()), page


def collect_seven(now):
    source = SOURCES["세븐일레븐"]
    end = now.date().replace(day=calendar.monthrange(now.year, now.month)[1])
    rows, incomplete = {}, set()

    def add(doc, tab, promo, url):
        initial = len(rows)
        for picture in elements(doc, "pic_product"):
            names = elements(picture, "name")
            price_node = elements(picture, "price")
            image_paths = picture.xpath("./img/@src")
            if not names or not price_node or not image_paths:
                continue
            values = [int(value.replace(",", "")) for value in
                      re.findall(r"\d[\d,]*", price_node[0].text_content())]
            link = picture.xpath('ancestor::a[contains(@href,"fncGoView")][1]/@href') or picture.xpath('ancestor::li[1]/a[contains(@href,"fncGoView")]/@href')
            code = re.search(r"fncGoView\('([^']+)'\)", link[0]) if link else None
            if not values or not code:
                continue
            name = names[0].text_content().strip()
            image = urljoin(source, image_paths[0])
            sku = re.search(r"/(\d{7})/(\d{6})\.", urlsplit(image or "").path)
            gift_names = picture.getparent().getparent().xpath(
                './a[contains(@href,"fncGoViewPre")]//div[@class="name"]/text()'
            ) if tab == 3 else []
            variant = hashlib.sha256("".join(gift_names).encode()).hexdigest()[:8] if gift_names else ""
            identifier = f"seven:{code[1]}:{tab}:{variant}"
            rows[identifier] = {
                "id": identifier, "store": "세븐일레븐", "name": name,
                "price": min(values), "originalPrice": max(values) if len(values) > 1 else None,
                "promo": promo, "image": image, "barcode": "".join(sku.groups()) if sku else None,
                "conditions": "증정 " + ", ".join(gift_names) if gift_names else None,
                "source": url, "start": str(now.date().replace(day=1)), "end": str(end),
                "periodBasis": "공식 월간 목록",
            }
        return len(rows) - initial

    # Fetch only the four landing pages concurrently. Process pagination
    # one tab at a time to keep the existing four-request limit.
    with ThreadPoolExecutor(max_workers=len(SEVEN_PROMOTIONS)) as pool:
        landing = {tab: pool.submit(fetch, f"{source}?ptab={tab}")
                   for tab in range(1, len(SEVEN_PROMOTIONS) + 1)}

    for tab, promo in enumerate(SEVEN_PROMOTIONS, 1):
        url = f"{source}?ptab={tab}"
        try:
            doc = landing[tab].result()
            counts = re.search(r'intTotalCount\s*=\s*"(\d+)"', "".join(doc.xpath("//script/text()")))
            if not counts:
                raise ValueError(f"Missing official total for tab {tab}")
            listed = int(counts[1])
            if not listed:
                raise ValueError(f"Empty official total for tab {tab}")
            first = doc.xpath('//*[@id="listUl"]')
            count = add(first[0], tab, promo, url) if first else 0
            failures = 0
            if count < listed:
                page_size = 3 if tab == 3 else 10
                last = 1 + (listed - count + page_size - 1) // page_size

                def get_page(page):
                    query = urlencode({
                        "intPageSize": page_size, "intCurrPage": page, "pTab": tab,
                        "cateCd1": "", "cateCd2": "", "cateCd3": "",
                    })
                    return fetch(urljoin(url, "listMoreAjax.asp") + "?" + query)

                initial = len(rows)
                with ThreadPoolExecutor(max_workers=4) as pool:
                    requests = [pool.submit(get_page, page) for page in range(2, last + 1)]
                    for request in requests:
                        try:
                            add(request.result(), tab, promo, url)
                        except (ValueError, OSError):
                            failures += 1
                count += len(rows) - initial
            if count != listed or failures:
                incomplete.add(promo)
            print(f"Seven tab {tab}: {count} of {listed} official rows", flush=True)
        except (ValueError, OSError) as exc:
            incomplete.add(promo)
            print(f"Seven tab {tab}: {exc}", flush=True)
    return list(rows.values()), incomplete


def main():
    now = datetime.now(SEOUL)
    with ThreadPoolExecutor(max_workers=5) as pool:
        seven_job = pool.submit(collect_seven, now)
        try:
            rows, pages = collect_emart(now, pool)
        except (ValueError, OSError, IndexError) as exc:
            print(f"이마트24 official source: {exc}", flush=True)
            rows, pages = [], 0
        seven, seven_incomplete = seven_job.result()
    publish(now, rows, pages, seven, seven_incomplete, report=True)


def supplement_seven(now, existing, seven, incomplete):
    """Use a newer official snapshot only for tabs the live job could not finish."""
    path = ROOT / "scripts/seven.json.gz"
    if not incomplete or not path.exists():
        return seven, incomplete
    snapshot = json.loads(gzip.decompress(path.read_bytes()))
    checked = datetime.fromisoformat(snapshot["checkedAt"])
    if checked > now or checked.strftime("%Y-%m") != now.strftime("%Y-%m"):
        return seven, incomplete
    if existing.get("checkedAt") and checked <= datetime.fromisoformat(existing["checkedAt"]):
        return seven, incomplete
    ids = {p["id"] for p in seven}
    extra = [{**p, "sourceChecked": str(checked.date())}
             for p in active_rows(snapshot, "세븐일레븐", now.date())
             if p["promo"] in incomplete and p["id"] not in ids
             and p["source"].startswith(SOURCES["세븐일레븐"] + "?ptab=")]
    return seven + extra, incomplete - set(snapshot["complete"])


def report_coverage(payload):
    lines = [f"### 행사 수집 현황 {payload['checkedAt']}", "",
             "| 브랜드 | 건수 | 수집 상태 |", "|---|---:|---|"]
    for store in SOURCES:
        status = payload["sources"][store]
        count, state = status["count"], status["state"]
        lines.append(f"| {store} | {count} | {state} |")
        if not count or state not in {"synced", "secondary"}:
            print(f"::warning title=행사 수집 점검::{store} {count}건 ({state})")
    lines.extend(["", "secondary는 보조 출처입니다. 수집 상태와 공식 원문 검증은 별개입니다.", ""])
    report = "\n".join(lines)
    print(report)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as summary:
            summary.write(report)


def publish(now, rows, pages, seven, seven_incomplete, *, report=False):
    target = ROOT / "data" / "catalog.json.gz"
    existing = read_baseline(target, os.environ.get("PYEONTEOL_PREVIOUS_CATALOG"), now)
    seven, seven_incomplete = supplement_seven(now, existing, seven, seven_incomplete)
    counts = {"이마트24": len(rows), "세븐일레븐": len(seven)}
    states = {"이마트24": "synced", "세븐일레븐": "partial" if seven_incomplete else "synced"}
    payload = {
        "checkedAt": now.isoformat(timespec="seconds"),
        "sources": {
            store: {"url": url, "count": counts.get(store, 0),
                    "state": states.get(store, "unavailable") if counts.get(store) else "unavailable"}
            for store, url in SOURCES.items()
        },
        "products": rows + seven,
    }
    for store, needs_fallback in (("이마트24", not rows), ("세븐일레븐", seven_incomplete)):
        if not needs_fallback:
            continue
        status = existing.get("sources", {}).get(store, {})
        source_checked = status.get("sourceChecked") or existing.get("checkedAt", "")[:10]
        fresh_ids = {p["id"] for p in seven}
        retained = [
            {**p, "sourceChecked": p.get("sourceChecked") or source_checked}
            for p in active_rows(existing, store, now.date())
            if store == "이마트24" or (p["promo"] in seven_incomplete and p["id"] not in fresh_ids)
        ]
        if retained:
            current = payload["sources"][store]
            current["state"] = "partial" if current["count"] else "retained"
            current["count"] += len(retained)
            if current["state"] == "retained":
                current["sourceChecked"] = source_checked
            payload["products"].extend(retained)
    # A single recent tab must not make older retained offers look current.
    dates = [p.setdefault("sourceChecked", str(now.date())) for p in payload["products"]
             if p["store"] == "세븐일레븐"]
    if dates:
        latest = max(dates)
        payload["sources"]["세븐일레븐"].update(
            sourceChecked=min(dates), latestChecked=latest,
            olderCount=sum(day < latest for day in dates))
    add_alternatives(payload, now, fetch, existing)
    if report:
        report_coverage(payload)
    validate_catalog(payload, now.date())
    write_catalog(target, payload)
    print(f"Collected {len(rows)} Emart promotions across {pages} official pages.")


def read_baseline(target, previous_path, now):
    baseline = json.loads(gzip.decompress(target.read_bytes())) if target.exists() else {}
    if not previous_path:
        return baseline
    try:
        previous = json.loads(gzip.decompress(Path(previous_path).read_bytes()))
        checked = datetime.fromisoformat(previous["checkedAt"])
        if not checked.tzinfo or checked > now:
            raise ValueError("Invalid previous catalog timestamp")
        if baseline and checked <= datetime.fromisoformat(baseline["checkedAt"]):
            return baseline
        validate_catalog(previous, checked.astimezone(SEOUL).date())
        return previous
    except (OSError, EOFError, ValueError, KeyError, TypeError) as exc:
        print(f"Previous published catalog ignored: {exc}", flush=True)
        return baseline


def active_rows(payload, store, day):
    stamp = str(day)
    return [p for p in payload.get("products", [])
            if p["store"] == store and p["start"] <= stamp <= p["end"]]


def validate_catalog(payload, day):
    products = payload["products"]
    ids = {p["id"] for p in products}
    if not products or len(ids) != len(products):
        raise ValueError("Empty catalog or duplicate product IDs")
    if set(payload["sources"]) != set(SOURCES):
        raise ValueError("Invalid source coverage")
    for product in products:
        start = date.fromisoformat(product["start"])
        end = date.fromisoformat(product["end"])
        price = product["price"]
        if product["store"] not in SOURCES or not start <= day <= end:
            raise ValueError(f"Outside the publication period: {product['id']}")
        if price is not None and (type(price) is not int or price <= 0):
            raise ValueError(f"Invalid price: {product['id']}")
    for store, status in payload["sources"].items():
        if status["count"] != len(active_rows(payload, store, day)):
            raise ValueError(f"Source count mismatch: {store}")


def add_alternatives(payload, now, fetch_page, existing):
    official = [p for p in payload["products"] if p.get("sourceKind") != "secondary"]
    payload["products"] = official[:]
    for store in ALTERNATIVES:
        previous = [p for p in active_rows(existing, store, now.date())
                    if p.get("sourceKind") == "secondary"]
        try:
            rows, status = collect(store, now.date(), fetch_page, official)
            if not rows:
                raise ValueError("Empty promotion list")
            if any((p.get("sourceChecked") or "") > status["sourceChecked"] for p in previous):
                raise ValueError("Source verification date moved backwards")
        except (ValueError, OSError) as exc:
            rows = previous
            status = dict(existing.get("sources", {}).get(store, {}))
            if rows:
                status.update(state="retained", count=len(rows))
            else:
                status = {"url": ALTERNATIVES[store], "state": "unavailable", "count": 0}
            print(f"{store} alternate source: {exc}", flush=True)
        payload["products"].extend(rows)
        payload["sources"][store] = status


def write_catalog(target, payload):
    temporary = target.with_suffix(".tmp")
    packed = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    temporary.write_bytes(gzip.compress(packed, mtime=0))
    temporary.replace(target)


if __name__ == "__main__":
    main()
