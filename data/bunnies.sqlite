CREATE TABLE IF NOT EXISTS bunny_types (
    bunny_id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    supply INTEGER NOT NULL,
    slice_share REAL NOT NULL,      -- Always 1.0 / 32.0 (0.03125)
    points_per_nft REAL NOT NULL    -- (1.0 / 32.0) / supply * 100000 (or raw share)
);

CREATE TABLE IF NOT EXISTS holders (
    wallet TEXT PRIMARY KEY,
    total_bunnies INTEGER NOT NULL,
    total_share REAL NOT NULL,      -- Sum of (count / supply) * (1/32)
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
