import { useState, useEffect, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ethers } from 'ethers';
import { useWallet } from '../context/WalletContext';

const MARKETPLACE_ADDRESS = '0x17539cca21c7933df5c980172d22659b8c345c5a';
const PROFILE_ADDRESS = '0xdf4dbf6536201370f95e06a0f8a7a70fe40e388a';
const MULTICALL3_ADDRESS = '0xcA11bde05977b3631167028862bE2a173976CA11';
const DONATE_ADDRESS = '0x47cc7bc669d4161bb6469708c417503168704717';
const CACHE_KEY = 'pcs_v1_collections_cache';
const BSC_CHAIN_ID_HEX = '0x38';

const KNOWN_COLLECTIONS = {
  '0xdf7952b35f24acf7fc0487d01c8d5690a60dba07': { name: 'Pancake Bunnies', tag: 'Official' },
  '0x0a8901b0e25deb55a87524f0cc164e9644020eba': { name: 'Pancake Squad', tag: 'Official' },
  '0x60935f36e4631f73f0f407e68642144e07ac7f5e': { name: 'Pancake Protectors', tag: 'Official' },
  '0x57a7c5d10c3f87f5617ac1c60da60082e44d539e': { name: 'PancakeSwap Squad / Event', tag: 'Official' },
  '0x3da8410e6ef658c06e277a2769816688c37496cf': { name: 'MOBOX MOMOverse', tag: 'Partner' },
  '0x9d305a42a3975ee4c1c57555bed5919889dce63f': { name: 'BSC Station / Partner NFT', tag: 'Partner' },
  '0x85f0e02cb992aa1f9f47112f815f519ef1a59e2d': { name: 'Polychain Monsters', tag: 'Partner' },
  '0x35c92b0c6b3b2c4e3e014e78004d57b65b0b6e4d': { name: 'SecondLive', tag: 'Partner' },
  '0x98893044e4a1f86c22f1f1443a6d56f0d0f31f0e': { name: 'BinaryX CyberDragon', tag: 'Partner' },
};

const RPC_ENDPOINTS = [
  'https://bsc.drpc.org',
  'https://bsc-dataseed1.binance.org/',
  'https://bsc-dataseed2.defibit.io/',
  'https://bsc-dataseed1.ninicoin.io/',
  'https://public-bsc.nownodes.io',
];

const MARKETPLACE_ABI = [
  'function viewCollections(uint256 cursor, uint256 size) external view returns (address[] collections, uint256 nextCursor)',
  'function viewAsksByCollectionAndSeller(address collection, address seller, uint256 cursor, uint256 size) external view returns (uint256[] tokenIds, tuple(address seller, uint256 price)[] askInfo, uint256 nextCursor)',
  'function cancelAskOrder(address _collection, uint256 _tokenId) external',
];

const PROFILE_ABI = ['function pauseProfile() external'];
const ERC721_META_ABI = ['function name() external view returns (string)'];
const MULTICALL3_ABI = [
  'function aggregate3(tuple(address target, bool allowFailure, bytes callData)[] calls) external view returns (tuple(bool success, bytes returnData)[] returnData)',
];

const marketIface = new ethers.Interface(MARKETPLACE_ABI);
const erc721Iface = new ethers.Interface(ERC721_META_ABI);
const multicallIface = new ethers.Interface(MULTICALL3_ABI);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shortenAddr = (addr) => `${addr.slice(0, 6)}...${addr.slice(-4)}`;

function CopyButton({ text, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      });
  };

  return (
    <button type="button" className="btn-copy" onClick={handleCopy}>
      {copied ? 'Copied!' : label}
    </button>
  );
}

async function rpcEthCall(to, data, onProgress) {
  if (window.ethereum) {
    try {
      const chainId = await window.ethereum.request({ method: 'eth_chainId' });
      if (chainId === BSC_CHAIN_ID_HEX) {
        return await window.ethereum.request({
          method: 'eth_call',
          params: [{ to, data }, 'latest'],
        });
      }
    } catch {
      // fall through to public RPCs
    }
  }

  let delayMs = 800;
  for (let attempt = 0; attempt < RPC_ENDPOINTS.length * 2; attempt++) {
    const url = RPC_ENDPOINTS[attempt % RPC_ENDPOINTS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'eth_call',
          params: [{ to, data }, 'latest'],
        }),
      });

      if (res.status === 429) {
        if (onProgress) {
          onProgress(`Rate limited (429) on ${new URL(url).hostname}, backing off ${delayMs}ms...`);
        }
        await sleep(delayMs);
        delayMs = Math.min(delayMs * 1.5, 4000);
        continue;
      }

      if (!res.ok) continue;
      const json = await res.json();
      if (json.result && json.result !== '0x') {
        return json.result;
      }
    } catch {
      // try next endpoint
    }
  }
  throw new Error('All public BSC RPC nodes returned 429 or failed. Wait 10 seconds and retry.');
}

async function getAllCollections(onProgress) {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    if (
      cached &&
      Array.isArray(cached.items) &&
      cached.items.length > 0 &&
      Date.now() - cached.ts < 86400000
    ) {
      return cached.items;
    }
  } catch {
    // ignore cache errors
  }

  const allCollections = [];
  let cursor = 0n;
  const pageSize = 50n;

  while (true) {
    onProgress(`Loading marketplace collections (offset ${cursor})...`);
    try {
      const callData = marketIface.encodeFunctionData('viewCollections', [cursor, pageSize]);
      const rawResult = await rpcEthCall(MARKETPLACE_ADDRESS, callData, onProgress);
      const [collections, nextCursor] = marketIface.decodeFunctionResult(
        'viewCollections',
        rawResult
      );

      if (!collections || collections.length === 0) break;
      allCollections.push(...collections);

      if (collections.length < Number(pageSize) || nextCursor === 0n) break;
      cursor = nextCursor;
      await sleep(350);
    } catch (err) {
      if (allCollections.length > 0) break;
      throw err;
    }
  }

  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), items: allCollections }));
  } catch {
    // ignore storage errors
  }
  return allCollections;
}

export default function Marketplace() {
  const { account, signer, connect } = useWallet();
  const [searchParams] = useSearchParams();
  const bunnyIdFilter = searchParams.get('bunnyId');

  const [walletInput, setWalletInput] = useState('');
  const [status, setStatus] = useState('');
  const [statusError, setStatusError] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [listings, setListings] = useState([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [txStates, setTxStates] = useState({});
  const [profileTx, setProfileTx] = useState({
    loading: false,
    done: false,
    text: 'Connect your registered wallet to release your locked profile NFT in one click.',
    txHash: null,
    error: false,
  });

  useEffect(() => {
    if (account && !walletInput) {
      setWalletInput(account);
    }
  }, [account, walletInput]);

  const handleFindOrders = useCallback(async () => {
    const trimmed = walletInput.trim();
    if (!ethers.isAddress(trimmed)) {
      setStatusError(true);
      setStatus('Please enter a valid BNB Smart Chain wallet address (0x...).');
      return;
    }

    const seller = ethers.getAddress(trimmed);
    setIsScanning(true);
    setStatusError(false);
    setHasSearched(true);
    setListings([]);
    setTxStates({});

    try {
      const collections = await getAllCollections((msg) => setStatus(msg));
      setStatus(`Scanning ${collections.length} collections for active asks...`);

      const found = [];
      const batchSize = 25;

      for (let i = 0; i < collections.length; i += batchSize) {
        const batch = collections.slice(i, i + batchSize);
        setStatus(
          `Checking collections ${i + 1}–${Math.min(i + batchSize, collections.length)} of ${collections.length}...`
        );

        const calls = batch.map((col) => ({
          target: MARKETPLACE_ADDRESS,
          allowFailure: true,
          callData: marketIface.encodeFunctionData('viewAsksByCollectionAndSeller', [
            col,
            seller,
            0n,
            100n,
          ]),
        }));

        const mcData = multicallIface.encodeFunctionData('aggregate3', [calls]);
        const rawMc = await rpcEthCall(MULTICALL3_ADDRESS, mcData, (msg) => setStatus(msg));
        const [results] = multicallIface.decodeFunctionResult('aggregate3', rawMc);

        results.forEach((res, idx) => {
          if (!res.success || res.returnData === '0x') return;
          try {
            const [tokenIds, askInfo] = marketIface.decodeFunctionResult(
              'viewAsksByCollectionAndSeller',
              res.returnData
            );
            const colAddr = batch[idx];
            const lowerCol = colAddr.toLowerCase();
            const meta = KNOWN_COLLECTIONS[lowerCol] || null;

            tokenIds.forEach((tid, tIdx) => {
              found.push({
                collection: colAddr,
                name: meta ? meta.name : null,
                tag: meta ? meta.tag : null,
                tokenId: tid.toString(),
                priceBnb: ethers.formatEther(askInfo[tIdx].price),
                priceWei: askInfo[tIdx].price,
              });
            });
          } catch {
            // skip decode errors
          }
        });

        await sleep(200);
      }

      // Resolve unknown collection names via ERC-721 name()
      const unknownCols = [...new Set(found.filter((f) => !f.name).map((f) => f.collection))];
      if (unknownCols.length > 0) {
        const nameCalls = unknownCols.map((col) => ({
          target: col,
          allowFailure: true,
          callData: erc721Iface.encodeFunctionData('name', []),
        }));
        try {
          const mcData = multicallIface.encodeFunctionData('aggregate3', [nameCalls]);
          const rawMc = await rpcEthCall(MULTICALL3_ADDRESS, mcData);
          const [results] = multicallIface.decodeFunctionResult('aggregate3', rawMc);
          const resolved = {};
          results.forEach((r, idx) => {
            if (!r.success || r.returnData === '0x') return;
            try {
              const [n] = erc721Iface.decodeFunctionResult('name', r.returnData);
              if (n) resolved[unknownCols[idx].toLowerCase()] = n;
            } catch {
              // ignore
            }
          });
          found.forEach((f) => {
            if (!f.name && resolved[f.collection.toLowerCase()]) {
              f.name = resolved[f.collection.toLowerCase()];
            }
          });
        } catch {
          // ignore name lookup failures
        }
      }

      setListings(found);
      setStatus(
        found.length > 0
          ? `Found ${found.length} active listing${found.length === 1 ? '' : 's'} for ${shortenAddr(seller)}.`
          : `No active listings found for ${shortenAddr(seller)} across ${collections.length} collections.`
      );
    } catch (err) {
      setStatusError(true);
      setStatus(err.message || 'Failed to scan marketplace listings.');
    } finally {
      setIsScanning(false);
    }
  }, [walletInput]);

  const handleCancelOrder = async (item) => {
    const key = `${item.collection}-${item.tokenId}`;
    setTxStates((prev) => ({
      ...prev,
      [key]: { loading: true, done: false, text: 'Confirm in wallet...', txHash: null, error: false },
    }));

    try {
      let activeSigner = signer;
      if (!activeSigner) {
        await connect();
        throw new Error('Wallet connected — click Cancel again to submit the transaction.');
      }
      const marketWrite = new ethers.Contract(MARKETPLACE_ADDRESS, MARKETPLACE_ABI, activeSigner);
      const tx = await marketWrite.cancelAskOrder(item.collection, BigInt(item.tokenId));

      setTxStates((prev) => ({
        ...prev,
        [key]: { loading: true, done: false, text: 'Pending confirmation...', txHash: tx.hash, error: false },
      }));

      await tx.wait(1);

      setTxStates((prev) => ({
        ...prev,
        [key]: { loading: false, done: true, text: 'Confirmed!', txHash: tx.hash, error: false },
      }));
    } catch (err) {
      setTxStates((prev) => ({
        ...prev,
        [key]: {
          loading: false,
          done: false,
          text: err.shortMessage || err.message || 'Transaction failed.',
          txHash: null,
          error: true,
        },
      }));
    }
  };

  const handlePauseProfile = async () => {
    setProfileTx({
      loading: true,
      done: false,
      text: 'Waiting for wallet confirmation...',
      txHash: null,
      error: false,
    });

    try {
      let activeSigner = signer;
      if (!activeSigner) {
        await connect();
        setProfileTx({
          loading: false,
          done: false,
          text: 'Wallet connected — click Pause Profile & Release NFT again to submit.',
          txHash: null,
          error: false,
        });
        return;
      }

      const profileWrite = new ethers.Contract(PROFILE_ADDRESS, PROFILE_ABI, activeSigner);
      const tx = await profileWrite.pauseProfile();

      setProfileTx({
        loading: true,
        done: false,
        text: 'Transaction submitted...',
        txHash: tx.hash,
        error: false,
      });

      await tx.wait(1);

      setProfileTx({
        loading: false,
        done: true,
        text: 'Profile paused and NFT released!',
        txHash: tx.hash,
        error: false,
      });
    } catch (err) {
      setProfileTx({
        loading: false,
        done: false,
        text: err.shortMessage || err.message || 'Failed to pause profile.',
        txHash: null,
        error: true,
      });
    }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>
            🛒 Active NFT <span>Listings Finder</span>
          </h1>
          <p className="subtitle">
            PancakeSwap NFT Market V1 Recovery &bull; Discover &amp; cancel sunsetted listings
            {bunnyIdFilter ? ` • Filtered from Bunny Races ID #${bunnyIdFilter}` : ''}
          </p>
        </div>
        <div className="badge mono">{shortenAddr(MARKETPLACE_ADDRESS)}</div>
      </div>

      {/* Donate Card */}
      <div className="card" style={{ padding: '1.25rem', marginBottom: '1.25rem', display: 'flex', gap: '1.25rem', alignItems: 'center', flexWrap: 'wrap' }}>
        <img
          src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${DONATE_ADDRESS}`}
          alt={`QR code for ${DONATE_ADDRESS}`}
          style={{ width: 88, height: 88, borderRadius: 12, background: '#fff', padding: 4 }}
        />
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontWeight: 700, marginBottom: '0.25rem' }}>
            Support This Free Tool <span className="pill-you">NFTs Welcome!</span>
          </div>
          <p className="subtitle" style={{ marginBottom: '0.5rem' }}>
            Did this help recover your listings? Tips on BNB Smart Chain (or other EVM chains) are appreciated.
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <span className="mono" style={{ fontSize: '0.8rem', wordBreak: 'break-all' }}>{DONATE_ADDRESS}</span>
            <CopyButton text={DONATE_ADDRESS} />
          </div>
        </div>
      </div>

      {/* Lookup Card */}
      <div className="card" style={{ padding: '1.25rem', marginBottom: '1.25rem' }}>
        <div className="controls">
          <input
            type="text"
            placeholder="0xYourWalletAddress..."
            value={walletInput}
            onChange={(e) => setWalletInput(e.target.value)}
          />
          <button className="btn-primary" onClick={handleFindOrders} disabled={isScanning}>
            {isScanning ? 'Scanning…' : 'Find Active Orders'}
          </button>
        </div>

        {status && (
          <div className="status" style={statusError ? { color: '#fca5a5' } : undefined}>
            {status}
          </div>
        )}

        {hasSearched && listings.length > 0 && (
          <table>
            <thead>
              <tr>
                <th>Collection</th>
                <th>Token ID</th>
                <th>Price (BNB)</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {listings.map((item) => {
                const key = `${item.collection}-${item.tokenId}`;
                const tx = txStates[key];
                return (
                  <tr key={key} className={tx?.done ? 'highlight-row' : ''}>
                    <td>
                      <div style={{ fontWeight: 600 }}>
                        {item.name || shortenAddr(item.collection)}{' '}
                        {item.tag && <span className="pill-you">{item.tag}</span>}
                      </div>
                      <div className="mono" style={{ fontSize: '0.75rem', color: 'var(--muted)', display: 'flex', gap: '0.4rem', alignItems: 'center', marginTop: '0.2rem' }}>
                        <span>{shortenAddr(item.collection)}</span>
                        <CopyButton text={item.collection} />
                      </div>
                    </td>
                    <td className="mono">
                      {item.tokenId} <CopyButton text={item.tokenId} />
                    </td>
                    <td className="mono">{item.priceBnb}</td>
                    <td>
                      <button
                        className="btn-secondary"
                        disabled={tx?.loading || tx?.done}
                        onClick={() => handleCancelOrder(item)}
                      >
                        {tx?.done ? 'Cancelled' : tx?.loading ? 'Pending…' : 'Cancel'}
                      </button>
                      {tx?.text && (
                        <div style={{ fontSize: '0.75rem', marginTop: '0.25rem', color: tx.error ? '#fca5a5' : 'var(--muted)' }}>
                          {tx.text}{' '}
                          {tx.txHash && (
                            <a
                              href={`https://bscscan.com/tx/${tx.txHash}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="wallet-btn"
                            >
                              BscScan
                            </a>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Manual BscScan Instructions */}
      <div className="card" style={{ padding: '1.25rem', marginBottom: '1.25rem' }}>
        <h2 style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>
          How to Manually Cancel &amp; Reclaim Your NFTs on BscScan
        </h2>
        <p className="subtitle" style={{ marginBottom: '0.75rem' }}>
          Prefer not to connect your wallet here? Use the verified contract directly:
        </p>
        <ol style={{ paddingLeft: '1.25rem', color: 'var(--text)', lineHeight: 1.7, fontSize: '0.9rem' }}>
          <li>
            Open{' '}
            <a
              href={`https://bscscan.com/address/${MARKETPLACE_ADDRESS}#writeContract`}
              target="_blank"
              rel="noopener noreferrer"
              className="wallet-btn"
            >
              PancakeSwap NFT Market V1 on BscScan
            </a>
          </li>
          <li>Click <strong>Connect to Web3</strong> and select your wallet on BNB Smart Chain.</li>
          <li>Expand function <strong>4. cancelAskOrder</strong> (<code>0x95f42098</code>).</li>
          <li>Paste the <strong>Collection Address</strong> into <code>_collection</code> and the <strong>Token ID</strong> into <code>_tokenId</code>, then click <strong>Write</strong>.</li>
        </ol>
      </div>

      {/* Profile NFT Recovery Card */}
      <div className="card" style={{ padding: '1.25rem' }}>
        <h2 style={{ fontSize: '1.1rem', marginBottom: '0.5rem' }}>
          How to Reclaim Your PancakeSwap Profile NFT
        </h2>
        <p className="subtitle" style={{ marginBottom: '0.75rem' }}>
          Release a locked Pancake Bunny or Squad NFT from your profile by calling <code>pauseProfile()</code>:
        </p>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap', padding: '0.85rem', background: 'rgba(15, 23, 42, 0.5)', borderRadius: '0.5rem', border: '1px solid var(--border)' }}>
          <div style={{ fontSize: '0.85rem', color: profileTx.error ? '#fca5a5' : 'var(--muted)' }}>
            <strong style={{ color: 'var(--text)' }}>Direct Transaction: pauseProfile()</strong>
            <div>
              {profileTx.text}{' '}
              {profileTx.txHash && (
                <a
                  href={`https://bscscan.com/tx/${profileTx.txHash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="wallet-btn"
                >
                  View on BscScan
                </a>
              )}
            </div>
          </div>
          <button
            className="btn-primary"
            disabled={profileTx.loading || profileTx.done}
            onClick={handlePauseProfile}
          >
            {profileTx.done ? 'Profile Paused' : profileTx.loading ? 'Pending…' : 'Pause Profile & Release NFT'}
          </button>
        </div>
      </div>
    </div>
  );
}
