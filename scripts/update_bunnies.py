import json
import os
import sqlite3
import time
from collections import defaultdict
import requests

# --- Configuration ---
CONTRACT_ADDRESS = "0xdf7952b35f24acf7fc0487d01c8d5690a60dba07".lower()
# keccak256("Transfer(address,address,uint256)")
TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"
# selector for getBunnyId(uint256)
GET_BUNNY_ID_SELECTOR = "0x270d2360"

RPC_URL = os.environ.get("BSC_RPC_URL", "https://bsc-dataseed1.binance.org/").strip()
DB_PATH = os.path.join("public", "data", "bunnies.sqlite")

DEFAULT_START_BLOCK = int(os.environ.get("START_BLOCK", "4960000"))
INITIAL_CHUNK_SIZE = int(os.environ.get("CHUNK_SIZE", "100"))
MIN_CHUNK_SIZE = 100
MAX_RETRIES = 6

ZERO_ADDR = "0x0000000000000000000000000000000000000000"


def rpc_call(method, params, retries=MAX_RETRIES):
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    }
    delay = 1.0
    for attempt in range(1, retries + 1):
        try:
            resp = requests.post(
                RPC_URL,
                data=json.dumps(payload),
                headers={"Content-Type": "application/json"},
                timeout=30,
            )
            if resp.status_code == 429:
                print(f"  [429] Rate limited; sleeping {delay:.1f}s (attempt {attempt}/{retries})...")
                time.sleep(delay)
                delay = min(delay * 2, 15.0)
                continue

            if resp.status_code == 400:
                print(f"  [HTTP 400] {resp.text[:200]}")
                raise RuntimeError(f"RPC_LIMIT:HTTP 400 {resp.text}")
            resp.raise_for_status()

            data = resp.json()

            if "error" in data:
                err = data["error"]
                code = err.get("code")
                msg = err.get("message", "")
                if code == -32005 or "limit exceeded" in msg.lower():
                    raise RuntimeError(f"RPC_LIMIT:{msg}")
                raise RuntimeError(f"RPC error {code}: {msg}")

            return data.get("result")
        except requests.RequestException as exc:
            if attempt == retries:
                raise
            print(f"  [NET] {exc}; retrying in {delay:.1f}s (attempt {attempt}/{retries})...")
            time.sleep(delay)
            delay = min(delay * 2, 15.0)

    raise RuntimeError(f"RPC call {method} failed after {retries} retries.")


def is_valid_sqlite_file(path):
    if not os.path.exists(path) or os.path.getsize(path) < 16:
        return False
    with open(path, "rb") as f:
        return f.read(16) == b"SQLite format 3\x00"


def init_db(db_path):
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    # If the file is currently plain-text SQL schema instead of binary SQLite, back it up and recreate
    if os.path.exists(db_path) and not is_valid_sqlite_file(db_path):
        backup_path = db_path + ".schema.sql"
        print(f"Note: {db_path} is plain text, not a binary SQLite DB. Moving to {backup_path}.")
        if os.path.exists(backup_path):
            os.remove(backup_path)
        os.rename(db_path, backup_path)

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS bunny_types (
            bunny_id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            supply INTEGER NOT NULL,
            slice_share REAL NOT NULL,
            points_per_nft REAL NOT NULL
        )
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS holders (
            wallet TEXT PRIMARY KEY,
            total_bunnies INTEGER NOT NULL,
            total_share REAL NOT NULL,
            rank INTEGER NOT NULL
        )
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS holder_bunnies (
            wallet TEXT NOT NULL,
            bunny_id INTEGER NOT NULL,
            count INTEGER NOT NULL,
            PRIMARY KEY (wallet, bunny_id)
        )
        """
    )
    cur.execute(
        "CREATE INDEX IF NOT EXISTS idx_holders_rank ON holders(rank)"
    )
    cur.execute(
        "CREATE INDEX IF NOT EXISTS idx_holder_bunnies_wallet ON holder_bunnies(wallet)"
    )
    # Internal sync tables for incremental block/token tracking
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS token_state (
            token_id INTEGER PRIMARY KEY,
            owner TEXT NOT NULL,
            bunny_id INTEGER
        )
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )
    conn.commit()
    return conn


def get_last_block(conn):
    cur = conn.cursor()
    cur.execute("SELECT value FROM meta WHERE key = 'last_block'")
    row = cur.fetchone()
    return int(row[0]) if row else (DEFAULT_START_BLOCK - 1)


def save_chunk(conn, token_updates, last_block):
    cur = conn.cursor()
    if token_updates:
        cur.executemany(
            """
            INSERT INTO token_state (token_id, owner, bunny_id)
            VALUES (?, ?, NULL)
            ON CONFLICT(token_id) DO UPDATE SET owner = excluded.owner
            """,
            token_updates,
        )
    cur.execute(
        """
        INSERT INTO meta (key, value)
        VALUES ('last_block', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
        """,
        (str(last_block),),
    )
    conn.commit()


def fetch_missing_bunny_ids(conn):
    cur = conn.cursor()
    cur.execute(
        "SELECT token_id FROM token_state WHERE bunny_id IS NULL AND owner != ?",
        (ZERO_ADDR,),
    )
    missing = [row[0] for row in cur.fetchall()]
    if not missing:
        return

    print(f"Resolving bunny_id for {len(missing)} token(s) via getBunnyId...")
    updates = []
    for idx, token_id in enumerate(missing, 1):
        call_data = GET_BUNNY_ID_SELECTOR + f"{token_id:064x}"
        try:
            res = rpc_call("eth_call", [{"to": CONTRACT_ADDRESS, "data": call_data}, "latest"])
            if res and res != "0x":
                bunny_id = int(res, 16)
                updates.append((bunny_id, token_id))
        except Exception as exc:
            print(f"  [WARN] getBunnyId({token_id}) failed: {exc}")

        if len(updates) >= 50:
            cur.executemany("UPDATE token_state SET bunny_id = ? WHERE token_id = ?", updates)
            conn.commit()
            updates.clear()

        if idx % 100 == 0:
            print(f"  Resolved {idx}/{len(missing)} token bunny_ids...")
        time.sleep(0.05)

    if updates:
        cur.executemany("UPDATE token_state SET bunny_id = ? WHERE token_id = ?", updates)
        conn.commit()


def rebuild_leaderboard_tables(conn):
    print("Rebuilding bunny_types, holders, and holder_bunnies tables...")
    cur = conn.cursor()

    cur.execute(
        """
        SELECT owner, bunny_id, COUNT(*)
        FROM token_state
        WHERE owner != ? AND bunny_id IS NOT NULL
        GROUP BY owner, bunny_id
        """,
        (ZERO_ADDR,),
    )
    rows = cur.fetchall()

    supply_by_type = defaultdict(int)
    wallet_bunnies = defaultdict(list)

    for wallet, bunny_id, count in rows:
        supply_by_type[bunny_id] += count
        wallet_bunnies[wallet].append((bunny_id, count))

    num_types = max(len(supply_by_type), 1)
    slice_share = 1.0 / 32.0 if len(supply_by_type) >= 32 else 1.0 / num_types

    cur.execute("DELETE FROM bunny_types")
    cur.execute("DELETE FROM holder_bunnies")
    cur.execute("DELETE FROM holders")

    bunny_type_rows = []
    points_per_type = {}
    for bunny_id, supply in sorted(supply_by_type.items()):
        pts_per_nft = (slice_share / supply) * 100000.0
        points_per_type[bunny_id] = slice_share / supply
        bunny_type_rows.append((bunny_id, f"Bunny #{bunny_id}", supply, slice_share, pts_per_nft))

    cur.executemany(
        """
        INSERT INTO bunny_types (bunny_id, name, supply, slice_share, points_per_nft)
        VALUES (?, ?, ?, ?, ?)
        """,
        bunny_type_rows,
    )

    hb_rows = []
    holder_scores = []
    for wallet, items in wallet_bunnies.items():
        total_bunnies = 0
        total_share = 0.0
        for bunny_id, count in items:
            hb_rows.append((wallet, bunny_id, count))
            total_bunnies += count
            total_share += count * points_per_type[bunny_id]
        holder_scores.append((wallet, total_bunnies, total_share))

    holder_scores.sort(key=lambda x: (-x[2], -x[1], x[0]))

    holder_rows = [
        (wallet, total_bunnies, total_share, rank)
        for rank, (wallet, total_bunnies, total_share) in enumerate(holder_scores, 1)
    ]

    cur.executemany(
        "INSERT INTO holder_bunnies (wallet, bunny_id, count) VALUES (?, ?, ?)",
        hb_rows,
    )
    cur.executemany(
        """
        INSERT INTO holders (wallet, total_bunnies, total_share, rank)
        VALUES (?, ?, ?, ?)
        """,
        holder_rows,
    )
    conn.commit()
    print(f"Done. {len(bunny_type_rows)} bunny types, {len(holder_rows)} holders indexed.")


def topic_to_address(topic_hex):
    return "0x" + topic_hex[-40:].lower()


def main():
    if not RPC_URL:
        raise SystemExit("BSC_RPC_URL is empty. Set it before running.")

    print(f"Using RPC: {RPC_URL}")
    print(f"Database : {DB_PATH}")

    conn = init_db(DB_PATH)
    latest_hex = rpc_call("eth_blockNumber", [])
    latest_block = int(latest_hex, 16)

    start_block = get_last_block(conn) + 1
    if start_block <= latest_block:
        print(f"Syncing Transfer logs from block {start_block} to {latest_block} ...")
        current = start_block
        chunk = INITIAL_CHUNK_SIZE
        total_events = 0

        while current <= latest_block:
            to_block = min(current + chunk - 1, latest_block)
            try:
                logs = rpc_call(
                    "eth_getLogs",
                    [
                        {
                            "fromBlock": hex(current),
                            "toBlock": hex(to_block),
                            "address": CONTRACT_ADDRESS,
                            "topics": [TRANSFER_TOPIC],
                        }
                    ],
                )
            except RuntimeError as exc:
                if str(exc).startswith("RPC_LIMIT:") and chunk > MIN_CHUNK_SIZE:
                    chunk = max(MIN_CHUNK_SIZE, chunk // 2)
                    print(f"  [LIMIT] Shrinking chunk size to {chunk} blocks and retrying {current}...")
                    time.sleep(0.5)
                    continue
                raise

            token_updates = []
            for log in logs or []:
                topics = log.get("topics", [])
                if len(topics) >= 4:
                    to_addr = topic_to_address(topics[2])
                    token_id = int(topics[3], 16)
                    token_updates.append((token_id, to_addr))

            save_chunk(conn, token_updates, to_block)
            total_events += len(token_updates)
            print(
                f"  Blocks {current} -> {to_block}: {len(token_updates)} transfers "
                f"(total: {total_events}, remaining: {latest_block - to_block})"
            )

            current = to_block + 1
            time.sleep(0.15)
    else:
        print(f"Transfer logs already up to date at block {latest_block}.")

    fetch_missing_bunny_ids(conn)
    rebuild_leaderboard_tables(conn)
    conn.close()


if __name__ == "__main__":
    main()
