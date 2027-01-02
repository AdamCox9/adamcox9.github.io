import os
import time
import sqlite3
import requests
from collections import defaultdict
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

ALCHEMY_KEY = os.environ.get("ALCHEMY_API_KEY", "").strip()
if not ALCHEMY_KEY:
    raise SystemExit("Set ALCHEMY_API_KEY first: $env:ALCHEMY_API_KEY='your_key'")

CONTRACT = "0xdf7952b35f24acf7fc0487d01c8d5690a60dba07"
DB_PATH = os.path.join("public", "data", "bunnies.sqlite")
NFT_BASE = f"https://bnb-mainnet.g.alchemy.com/nft/v3/{ALCHEMY_KEY}"
RPC_URL = f"https://bnb-mainnet.g.alchemy.com/v2/{ALCHEMY_KEY}"

session = requests.Session()
retry = Retry(
    total=5,
    backoff_factor=1.5,
    status_forcelist=[429, 500, 502, 503, 504],
    allowed_methods=["GET", "POST"],
)
session.mount("https://", HTTPAdapter(max_retries=retry))


def init_db(conn):
    cur = conn.cursor()
    cur.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    cur.execute("CREATE TABLE IF NOT EXISTS raw_owners (token_id TEXT PRIMARY KEY, wallet TEXT NOT NULL)")
    cur.execute("CREATE TABLE IF NOT EXISTS raw_tokens (token_id TEXT PRIMARY KEY, bunny_id INTEGER NOT NULL, name TEXT)")
    conn.commit()


def get_meta(conn, key):
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row[0] if row else None


def set_meta(conn, key, value):
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (key, str(value)))
    conn.commit()


def get_latest_block():
    resp = session.post(
        RPC_URL,
        json={"jsonrpc": "2.0", "id": 1, "method": "eth_blockNumber", "params": []},
        timeout=30,
    )
    resp.raise_for_status()
    return int(resp.json()["result"], 16)


def normalize_tid(raw_tid):
    s = str(raw_tid)
    return str(int(s, 16) if s.startswith("0x") else int(s))


def extract_bunny_id(nft):
    raw = (nft.get("raw") or {}).get("metadata") or {}
    if not isinstance(raw, dict):
        raw = {}

    name = raw.get("name") or nft.get("name") or ""
    bunny_id = raw.get("bunnyId")

    if bunny_id is None:
        attrs = raw.get("attributes")
        if isinstance(attrs, dict):
            for k in ("bunnyId", "bunny_id", "type"):
                if k in attrs and attrs[k] is not None:
                    bunny_id = attrs[k]
                    break
        elif isinstance(attrs, list):
            for attr in attrs:
                if not isinstance(attr, dict):
                    continue
                if str(attr.get("trait_type", "")).lower() in ("bunnyid", "bunny_id", "type"):
                    bunny_id = attr.get("value")
                    break

    try:
        bid = int(bunny_id) if bunny_id is not None else -1
    except (TypeError, ValueError):
        bid = -1

    return bid, name

def sync_owners(conn):
    if get_meta(conn, "owners_done") == "1":
        count = conn.execute("SELECT COUNT(DISTINCT wallet) FROM raw_owners").fetchone()[0]
        print(f"Owners already synced ({count} wallets). Skipping.")
        return

    page_key = get_meta(conn, "owners_page_key") or None
    page = int(get_meta(conn, "owners_page") or "0")
    print("Syncing owners with checkpointing...")

    while True:
        params = {"contractAddress": CONTRACT, "withTokenBalances": "true"}
        if page_key:
            params["pageKey"] = page_key

        resp = session.get(f"{NFT_BASE}/getOwnersForContract", params=params, timeout=90)
        resp.raise_for_status()
        data = resp.json()

        rows = []
        for entry in data.get("owners", []):
            addr = entry["ownerAddress"].lower()
            for tb in entry.get("tokenBalances", []):
                rows.append((normalize_tid(tb["tokenId"]), addr))

        conn.executemany("INSERT OR REPLACE INTO raw_owners (token_id, wallet) VALUES (?, ?)", rows)
        page += 1
        page_key = data.get("pageKey")

        set_meta(conn, "owners_page", page)
        if page_key:
            set_meta(conn, "owners_page_key", page_key)
        else:
            set_meta(conn, "owners_done", "1")
            conn.execute("DELETE FROM meta WHERE key = 'owners_page_key'")
            conn.commit()
            print(f"  Owners page {page} saved. Done!")
            break

        total_wallets = conn.execute("SELECT COUNT(DISTINCT wallet) FROM raw_owners").fetchone()[0]
        print(f"  Owners page {page} saved ({total_wallets} wallets so far).")
        time.sleep(0.15)


def sync_metadata(conn):
    if get_meta(conn, "meta_done") == "1":
        count = conn.execute("SELECT COUNT(*) FROM raw_tokens").fetchone()[0]
        print(f"Metadata already synced ({count} tokens). Skipping.")
        return

    page_key = get_meta(conn, "meta_page_key") or None
    page = int(get_meta(conn, "meta_page") or "0")
    print("Syncing token metadata with checkpointing...")

    while True:
        params = {"contractAddress": CONTRACT, "withMetadata": "true", "limit": 100}
        if page_key:
            params["pageKey"] = page_key

        resp = session.get(f"{NFT_BASE}/getNFTsForContract", params=params, timeout=60)
        resp.raise_for_status()
        data = resp.json()

        rows = []
        for nft in data.get("nfts", []):
            tid = normalize_tid(nft["tokenId"])
            bid, name = extract_bunny_id(nft)
            rows.append((tid, bid, name))

        conn.executemany("INSERT OR REPLACE INTO raw_tokens (token_id, bunny_id, name) VALUES (?, ?, ?)", rows)
        page += 1
        page_key = data.get("pageKey")

        set_meta(conn, "meta_page", page)
        if page_key:
            set_meta(conn, "meta_page_key", page_key)
        else:
            set_meta(conn, "meta_done", "1")
            conn.execute("DELETE FROM meta WHERE key = 'meta_page_key'")
            conn.commit()
            print(f"  Metadata page {page} saved. Done!")
            break

        if page % 10 == 0:
            total = conn.execute("SELECT COUNT(*) FROM raw_tokens").fetchone()[0]
            print(f"  Metadata page {page} saved ({total} tokens so far).")
        time.sleep(0.05)


def build_final_tables(conn, latest_block):
    print("Building bunny_types, holders, and holder_bunnies...")
    cur = conn.cursor()

    cur.execute("DROP TABLE IF EXISTS bunny_types")
    cur.execute("DROP TABLE IF EXISTS holders")
    cur.execute("DROP TABLE IF EXISTS holder_bunnies")

    cur.execute("CREATE TABLE bunny_types (bunny_id INTEGER PRIMARY KEY, name TEXT, supply INTEGER, slice_share REAL)")
    cur.execute("CREATE TABLE holders (wallet TEXT PRIMARY KEY, total_bunnies INTEGER, total_share REAL, rank INTEGER)")
    cur.execute("CREATE TABLE holder_bunnies (wallet TEXT, bunny_id INTEGER, count INTEGER)")

    supply_by_type = defaultdict(int)
    bunny_names = {}
    wallet_bunny_counts = defaultdict(lambda: defaultdict(int))

    for wallet, bid, name in cur.execute("""
        SELECT o.wallet, t.bunny_id, t.name
        FROM raw_owners o
        JOIN raw_tokens t ON o.token_id = t.token_id
        WHERE t.bunny_id >= 0
    """):
        supply_by_type[bid] += 1
        wallet_bunny_counts[wallet][bid] += 1
        if bid not in bunny_names and name:
            bunny_names[bid] = name

    holders_rows = []
    for wallet, counts in wallet_bunny_counts.items():
        total_bunnies = sum(counts.values())
        total_share = sum(
            (cnt / supply_by_type[bid]) * (1.0 / 32.0)
            for bid, cnt in counts.items()
            if supply_by_type[bid] > 0
        )
        holders_rows.append((wallet, total_bunnies, total_share))

    holders_rows.sort(key=lambda x: x[2], reverse=True)

    for bid, supply in sorted(supply_by_type.items()):
        cur.execute(
            "INSERT INTO bunny_types (bunny_id, name, supply, slice_share) VALUES (?, ?, ?, ?)",
            (bid, bunny_names.get(bid, f"Bunny Type {bid}"), supply, 1.0 / 32.0),
        )

    for rank, (wallet, total_bunnies, total_share) in enumerate(holders_rows, start=1):
        cur.execute(
            "INSERT INTO holders (wallet, total_bunnies, total_share, rank) VALUES (?, ?, ?, ?)",
            (wallet, total_bunnies, total_share, rank),
        )
        for bid, cnt in wallet_bunny_counts[wallet].items():
            cur.execute(
                "INSERT INTO holder_bunnies (wallet, bunny_id, count) VALUES (?, ?, ?)",
                (wallet, bid, cnt),
            )

    set_meta(conn, "last_synced_block", str(latest_block))
    conn.commit()
    print(f"Done! Built {len(holders_rows)} holders and {len(supply_by_type)} bunny types at block {latest_block}.")


def main():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    init_db(conn)
    latest_block = get_latest_block()
    sync_owners(conn)
    sync_metadata(conn)
    build_final_tables(conn, latest_block)
    conn.close()


if __name__ == "__main__":
    main()
