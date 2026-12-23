import json
import ssl
import urllib.request
from pathlib import Path

ctx = ssl.create_default_context()

def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
        return json.loads(resp.read().decode("utf-8"))

mi = fetch_json("https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=20261222&type=ALLBUT0999&response=json")
twse_map = {}
for tb in mi["tables"]:
    if "證券代號" in tb.get("fields", []):
        for r in tb["data"]:
            twse_map[r[0].strip()] = r[1].strip()

otc = fetch_json("https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=2026/12/22&type=EW&response=json")
tpex_map = {}
for r in otc["tables"][0]["data"]:
    tpex_map[r[0].strip()] = r[1].strip()

cfg = json.loads(Path("/Users/yangjack/.gemini/antigravity/scratch/tw_institutional_flow/config/sectors.json").read_text())
print(f"Total categories: {len(cfg['categories'])}, Total sectors: {len(cfg['sectors'])}")
missing = []
total_stocks = 0
for sec in cfg["sectors"]:
    cnt = len(sec["stocks"])
    total_stocks += cnt
    if not (5 <= cnt <= 15):
        print(f"COUNT OUT OF RANGE: {sec['name']} has {cnt}")
    for st in sec["stocks"]:
        code = st["code"]
        if code in twse_map:
            official = twse_map[code]
        elif code in tpex_map:
            official = tpex_map[code]
        else:
            missing.append((sec["name"], code, st["name"]))
            continue
        if official != st["name"]:
            print(f"NAME DIFF in {sec['name']}: {code} config={st['name']!r} -> official={official!r}")

print(f"Total stock entries checked: {total_stocks}, Missing: {len(missing)}")
for m in missing:
    print("  MISSING:", m)
