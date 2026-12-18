import os
import sqlite3
from collections import defaultdict
from pathlib import Path
from web3 import Web3

CONTRACT_ADDRESS = Web3.to_checksum_address(
    "0xdf7952b35f24acf7fc0487d01c8d5690a60dba07"
)
# Pancake Bunnies deployment block on BSC
DEPLOY_BLOCK = 609000
CHUNK_SIZE = 5000  # Lower this (e.g., 1000) if your RPC rate-limits eth_getLogs

RPC_URL = os.environ.get("BSC_RPC_URL", "https://bsc-dataseed.binance.org/")
DB_PATH = Path(__file__).resolve().parent.parent / "data" / "bunnies.sqlite"

ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"

MINIMAL_ABI = [
    {
        "anonymous": False,
        "inputs": [
            {"indexed": True, "name": "from", "type": "address"},
            {"indexed": True, "name": "to", "type": "address"},
            {"indexed": True, "name": "tokenId", "type": "uint256"},
        ],
        "name": "Transfer",
        "type": "event",
    },
    {
        "inputs": [{"name": "tokenId", "type": "uint256"}],
        "name": "getBunnyId",
        "outputs": [{"name": "", "type": "uint8"}],
        "stateMutability": "view",
        "type": "function",
    },
    {
        "inputs": [{"name": "_bunnyId", "type": "uint8"}],
        "name": "getBunnyName",
        "outputs": [{"name": "", "type": "string"}],
        "stateMutability": "view",
        "type": "function",
    },
    {
        "inputs": [{"name": "_bunnyId", "type": "uint8"}],
        "name": "bunnyCount",
        "outputs": [{"name": "", "type": "uint256"}],
        "stateMutability": "view",
        "type": "function",
    },
]

# Known 32 Pancake Bunny IDs (0–31)
NUM_BUNNY_TYPES = 32
SLICE_SHARE = 1.0 / NUM_BUNNY_TYPES


def init_db(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS bunny_types (
            bunny_id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            supply INTEGER NOT NULL,
            slice_share REAL NOT NULL,
            points_per_nft REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS token_owners (
            token_id INTEGER PRIMARY KEY,
            wallet TEXT NOT NULL,
            bunny_id INTEGER
        );

        CREATE TABLE IF NOT EXISTS holders (
            wallet TEXT PRIMARY KEY,
            total_bunnies INTEGER NOT NULL,
            total_share REAL NOT NULL,
            rank INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS holder_bunnies (
            wallet TEXT NOT NULL,
            bunny_id INTEGER NOT NULL,
            count INTEGER NOT NULL,
            PRIMARY KEY (wallet, bunny_id)
        );

        CREATE INDEX IF NOT EXISTS idx_holders_rank ON holders(rank);
        CREATE INDEX IF NOT EXISTS idx_holder_bunnies_wallet ON holder_bunnies(wallet);
        """
    )
    conn.commit()


def main() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    w3 = Web3(Web3.HTTPProvider(RPC_URL))
    if not w3.is_connected():
        raise RuntimeError(f"Could not connect to BSC RPC at {RPC_URL}")

    contract = w3.eth.contract(address=CONTRACT_ADDRESS, abi=MINIMAL_ABI)
    conn = sqlite3.connect(DB_PATH)
    init_db(conn)

    # 1. Refresh bunny_types metadata & supply for IDs 0..31
    supplies = {}
    bunny_rows = []
    for bunny_id in range(NUM_BUNNY_TYPES):
        try:
            name = contract.functions.getBunnyName(bunny_id).call() or f"Bunny #{bunny_id}"
            supply = int(contract.functions.bunnyCount(bunny_id).call())
        except Exception:
            name = f"Bunny #{bunny_id}"
            supply = 0
        supplies[bunny_id] = supply
        points_per_nft = (SLICE_SHARE / supply * 100000.0) if supply > 0 else 0.0
        bunny_rows.append((bunny_id, name, supply, SLICE_SHARE, points_per_nft))

    conn.execute("DELETE FROM bunny_types")
    conn.executemany(
        "INSERT INTO bunny_types (bunny_id, name, supply, slice_share, points_per_nft) VALUES (?, ?, ?, ?, ?)",
        bunny_rows,
    )
    conn.commit()

    # 2. Incrementally index Transfer events from last_block
    row = conn.execute("SELECT value FROM meta WHERE key = 'last_block'").fetchone()
    start_block = int(row[0]) + 1 if row else DEPLOY_BLOCK
    latest_block = w3.eth.block_number

    print(f"Scanning Transfer events from block {start_block} to {latest_block}...")
    for from_blk in range(start_block, latest_block + 1, CHUNK_SIZE):
        to_blk = min(from_blk + CHUNK_SIZE - 1, latest_block)
        logs = contract.events.Transfer().get_logs(from_block=from_blk, to_block=to_blk)
        for ev in logs:
            token_id = int(ev["args"]["tokenId"])
            to_addr = ev["args"]["to"].lower()
            if to_addr == ZERO_ADDRESS:
                conn.execute("DELETE FROM token_owners WHERE token_id = ?", (token_id,))
            else:
                conn.execute(
                    """
                    INSERT INTO token_owners (token_id, wallet, bunny_id)
                    VALUES (?, ?, NULL)
                    ON CONFLICT(token_id) DO UPDATE SET wallet = excluded.wallet
                    """,
                    (token_id, to_addr),
                )
        conn.execute(
            "INSERT INTO meta (key, value) VALUES ('last_block', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (str(to_blk),),
        )
        conn.commit()

    # 3. Fetch bunny_id for any newly seen tokens
    missing = conn.execute("SELECT token_id FROM token_owners WHERE bunny_id IS NULL").fetchall()
    print(f"Fetching bunny_id for {len(missing)} new tokens...")
    for (token_id,) in missing:
        try:
            bid = int(contract.functions.getBunnyId(token_id).call())
            conn.execute("UPDATE token_owners SET bunny_id = ? WHERE token_id = ?", (bid, token_id))
        except Exception as exc:
            print(f"Skipping token {token_id}: {exc}")
    conn.commit()

    # 4. Aggregate holder_bunnies and holders leaderboard
    wallet_bunnies = defaultdict(lambda: defaultdict(int))
    for wallet, bunny_id in conn.execute(
        "SELECT wallet, bunny_id FROM token_owners WHERE bunny_id IS NOT NULL"
    ):
        wallet_bunnies[wallet][bunny_id] += 1

    holder_bunny_rows = []
    holder_scores = []
    for wallet, counts in wallet_bunnies.items():
        total_bunnies = 0
        total_share = 0.0
        for bunny_id, count in counts.items():
            holder_bunny_rows.append((wallet, bunny_id, count))
            total_bunnies += count
            supply = supplies.get(bunny_id, 0)
            if supply > 0:
                total_share += (count / supply) * SLICE_SHARE
        holder_scores.append((wallet, total_bunnies, total_share))

    holder_scores.sort(key=lambda x: (-x[2], -x[1], x[0]))
    ranked_rows = [
        (wallet, total_bunnies, total_share, rank)
        for rank, (wallet, total_bunnies, total_share) in enumerate(holder_scores, start=1)
    ]

    conn.execute("DELETE FROM holder_bunnies")
    conn.execute("DELETE FROM holders")
    conn.executemany(
        "INSERT INTO holder_bunnies (wallet, bunny_id, count) VALUES (?, ?, ?)",
        holder_bunny_rows,
    )
    conn.executemany(
        "INSERT INTO holders (wallet, total_bunnies, total_share, rank) VALUES (?, ?, ?, ?)",
        ranked_rows,
    )
    conn.commit()
    conn.close()
    print(f"Done! Wrote {len(ranked_rows)} holders to {DB_PATH}")


if __name__ == "__main__":
    main()
