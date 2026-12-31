import { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '../context/WalletContext';
import { CONTRACTS } from '../config/contracts';

const DB_URL = '/data/bunnies.sqlite';
const SQL_WASM_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3';

function shortAddr(addr) {
  if (!addr) return '';
  return addr.length > 12 ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : addr;
}

function loadSqlJsScript() {
  return new Promise((resolve, reject) => {
    if (window.initSqlJs) {
      resolve(window.initSqlJs);
      return;
    }
    const existing = document.querySelector('script[data-sqljs]');
    if (existing) {
      existing.addEventListener('load', () => resolve(window.initSqlJs));
      existing.addEventListener('error', reject);
      return;
    }
    const script = document.createElement('script');
    script.src = `${SQL_WASM_CDN}/sql-wasm.js`;
    script.async = true;
    script.dataset.sqljs = 'true';
    script.onload = () => resolve(window.initSqlJs);
    script.onerror = () => reject(new Error('Failed to load sql.js from CDN'));
    document.head.appendChild(script);
  });
}

function seedSampleDb(db) {
  db.run(`
    CREATE TABLE bunny_types (bunny_id INTEGER PRIMARY KEY, name TEXT, supply INTEGER, slice_share REAL);
    CREATE TABLE holders (wallet TEXT PRIMARY KEY, total_bunnies INTEGER, total_share REAL, rank INTEGER);
    CREATE TABLE holder_bunnies (wallet TEXT, bunny_id INTEGER, count INTEGER);

    INSERT INTO bunny_types VALUES
      (0, 'Swapsies', 5150, 0.03125),
      (1, 'Drizzle', 2500, 0.03125),
      (14, 'Easter 21 Champion', 500, 0.03125);

    INSERT INTO holders VALUES
      ('0x111111111111111111111111111111111111dead', 14, 0.0005125, 1),
      ('0x222222222222222222222222222222222222beef', 6, 0.0002010, 2),
      ('0x333333333333333333333333333333333333cafe', 2, 0.0000750, 3);

    INSERT INTO holder_bunnies VALUES
      ('0x111111111111111111111111111111111111dead', 14, 8),
      ('0x111111111111111111111111111111111111dead', 1, 6),
      ('0x222222222222222222222222222222222222beef', 14, 3),
      ('0x222222222222222222222222222222222222beef', 0, 3),
      ('0x333333333333333333333333333333333333cafe', 14, 1),
      ('0x333333333333333333333333333333333333cafe', 1, 1);
  `);
}

export default function Leaderboard() {
  const { account } = useWallet();
  const [db, setDb] = useState(null);
  const [statusBadge, setStatusBadge] = useState('Loading SQLite…');
  const [statusNote, setStatusNote] = useState('');
  const [filter, setFilter] = useState('');
  const [selectedWallet, setSelectedWallet] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      try {
        const initSqlJs = await loadSqlJsScript();
        const SQL = await initSqlJs({
          locateFile: (file) => `${SQL_WASM_CDN}/${file}`,
        });

        let database;
        try {
          const res = await fetch(DB_URL);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);

          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('text/html')) {
            throw new Error('Got HTML instead of SQLite file (file missing in public/data/)');
          }

          const buf = await res.arrayBuffer();
          const header = new TextDecoder().decode(new Uint8Array(buf, 0, 15));
          if (header !== 'SQLite format 3') {
            throw new Error('Invalid SQLite file header');
          }

          database = new SQL.Database(new Uint8Array(buf));
          if (!cancelled) {
            setStatusBadge('SQLite Loaded');
            setStatusNote(`Querying ${DB_URL} locally in browser (0 RPC calls).`);
          }
        } catch {
          database = new SQL.Database();
          seedSampleDb(database);
          if (!cancelled) {
            setStatusBadge('Preview Mode');
            setStatusNote(`Could not find valid ${DB_URL} — showing sample in-memory SQLite data.`);
          }
        }

        if (!cancelled) setDb(database);
      } catch (err) {
        if (!cancelled) {
          setStatusBadge('Load Error');
          setStatusNote(err.message || 'Failed to initialize sql.js.');
        }
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = useMemo(() => {
    if (!db) return [];
    const trimmed = filter.trim();
    const query = trimmed
      ? `SELECT rank, wallet, total_bunnies, total_share FROM holders WHERE wallet LIKE $f ORDER BY rank ASC LIMIT 100`
      : `SELECT rank, wallet, total_bunnies, total_share FROM holders ORDER BY rank ASC LIMIT 100`;

    const stmt = db.prepare(query);
    if (trimmed) stmt.bind({ $f: `%${trimmed}%` });

    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    stmt.free();
    return out;
  }, [db, filter]);

  const maxShare = useMemo(
    () => Math.max(...rows.map((r) => r.total_share), 0.000001),
    [rows]
  );

  const breakdown = useMemo(() => {
    if (!db || !selectedWallet) return [];
    const stmt = db.prepare(`
      SELECT hb.bunny_id, bt.name, hb.count, bt.supply,
             (CAST(hb.count AS REAL) / bt.supply) * (1.0 / 32.0) AS share
      FROM holder_bunnies hb
      JOIN bunny_types bt ON bt.bunny_id = hb.bunny_id
      WHERE hb.wallet = $w
      ORDER BY share DESC
    `);
    stmt.bind({ $w: selectedWallet });

    const out = [];
    while (stmt.step()) out.push(stmt.getAsObject());
    stmt.free();
    return out;
  }, [db, selectedWallet]);

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>
            🐇 Bunny <span>Races</span>
          </h1>
          <p className="subtitle">
            Pancake Bunnies Leaderboard &bull; Each of the 32 bunny types = 1/32 (3.125%) of total share
          </p>
        </div>
        <div className="badge">{statusBadge}</div>
      </div>

      <div className="controls">
        <input
          type="text"
          placeholder="Filter by wallet address (0x...)"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        {account && (
          <button
            className="btn-secondary"
            onClick={() => {
              setFilter(account);
              setSelectedWallet(account.toLowerCase());
            }}
          >
            Find My Rank
          </button>
        )}
      </div>

      {statusNote && <div className="status">{statusNote}</div>}

      <div className="card">
        <table>
          <thead>
            <tr>
              <th style={{ width: 70 }}>Rank</th>
              <th>Wallet</th>
              <th>Bunnies</th>
              <th>Points (/100k)</th>
              <th>Ecosystem Share</th>
              <th>Progress</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={6} style={{ color: 'var(--muted)', textAlign: 'center' }}>
                  {db ? 'No matching wallets found.' : 'Loading leaderboard…'}
                </td>
              </tr>
            ) : (
              rows.map((r) => {
                const isMe = account && r.wallet.toLowerCase() === account.toLowerCase();
                const pct = `${(r.total_share * 100).toFixed(4)}%`;
                const pts = (r.total_share * 100000).toFixed(2);
                const barWidth = `${Math.min(100, (r.total_share / maxShare) * 100).toFixed(1)}%`;

                return (
                  <tr key={r.wallet} className={isMe ? 'highlight-row' : ''}>
                    <td className="mono">#{r.rank}</td>
                    <td className="mono">
                      <button className="wallet-btn" onClick={() => setSelectedWallet(r.wallet)}>
                        {shortAddr(r.wallet)}
                      </button>
                      {isMe && <span className="pill-you">You</span>}
                    </td>
                    <td className="mono">{r.total_bunnies}</td>
                    <td className="mono">{pts}</td>
                    <td className="mono">{pct}</td>
                    <td>
                      <div className="bar-wrap">
                        <div className="bar-fill" style={{ width: barWidth }} />
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {selectedWallet && (
        <div className="card details">
          <div className="details-header">
            <h2>Breakdown for {shortAddr(selectedWallet)}</h2>
            <button className="btn-secondary" onClick={() => setSelectedWallet(null)}>
              Close
            </button>
          </div>
          <table>
            <thead>
              <tr>
                <th>Bunny ID</th>
                <th>Name</th>
                <th>Owned</th>
                <th>Supply</th>
                <th>Share Contribution</th>
                <th>Market</th>
              </tr>
            </thead>
            <tbody>
              {breakdown.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ color: 'var(--muted)', textAlign: 'center' }}>
                    No bunny breakdown rows found for this wallet.
                  </td>
                </tr>
              ) : (
                breakdown.map((b) => (
                  <tr key={b.bunny_id}>
                    <td className="mono">#{b.bunny_id}</td>
                    <td>{b.name}</td>
                    <td className="mono">{b.count}</td>
                    <td className="mono">{b.supply}</td>
                    <td className="mono">{(b.share * 100).toFixed(4)}%</td>
                    <td>
                      <Link className="wallet-btn" to={`/market?bunnyId=${b.bunny_id}`}>
                        View Floor
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      <footer className="page-footer">
        lolbunny.fun &bull; Contract: <span className="mono">{CONTRACTS.PANCAKE_BUNNIES}</span> &bull; Powered by static SQLite + sql.js
      </footer>
    </div>
  );
}
