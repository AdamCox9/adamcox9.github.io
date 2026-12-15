<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PancakeSwap NFT V1 Active Listings Lookup</title>
  <style>
    body {
      font-family: system-ui, -apple-system, sans-serif;
      max-width: 780px;
      margin: 2rem auto;
      padding: 0 1rem;
      background: #0f172a;
      color: #f8fafc;
    }
    .controls {
      display: flex;
      gap: 0.5rem;
      margin-bottom: 1rem;
    }
    input {
      flex: 1;
      padding: 0.65rem 0.85rem;
      border-radius: 6px;
      border: 1px solid #334155;
      background: #1e293b;
      color: #f8fafc;
      font-family: monospace;
    }
    button {
      padding: 0.65rem 1.25rem;
      border-radius: 6px;
      border: none;
      background: #1fc7d4;
      color: #0f172a;
      font-weight: 700;
      cursor: pointer;
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    #status {
      color: #94a3b8;
      margin-bottom: 1rem;
      font-size: 0.9rem;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 1rem;
      background: #1e293b;
      border-radius: 8px;
      overflow: hidden;
    }
    th, td {
      text-align: left;
      padding: 0.75rem 1rem;
      border-bottom: 1px solid #334155;
      font-size: 0.9rem;
    }
    th {
      background: #334155;
    }
    .mono {
      font-family: monospace;
    }
  </style>
</head>
<body>
  <h2>PancakeSwap NFT V1 Active Listings</h2>
  <p>Enter a BNB Chain wallet address to query live ask orders directly from the marketplace contract.</p>

  <div class="controls">
    <input id="walletInput" type="text" placeholder="0xYourWalletAddress..." />
    <button id="searchBtn">Find Active Orders</button>
  </div>

  <div id="status"></div>
  <div id="results"></div>

  <script type="module">
    import { ethers } from "https://esm.sh/ethers@6.13.4";

    const RPC_URL = "https://bsc.drpc.org";
    const MARKETPLACE_ADDRESS = "0x17539cca21c7933df5c980172d22659b8c345c5a";

    const MARKETPLACE_ABI = [
      "function viewCollections(uint256 cursor, uint256 size) external view returns (address[] collections, uint256 nextCursor)",
      "function viewAsksByCollectionAndSeller(address collection, address seller, uint256 cursor, uint256 size) external view returns (uint256[] tokenIds, tuple(address seller, uint256 price)[] askInfo, uint256 nextCursor)"
    ];

    // Static BSC provider prevents network auto-detect loops in browser
    const bscNetwork = ethers.Network.from({ name: "binance", chainId: 56 });
    const provider = new ethers.JsonRpcProvider(RPC_URL, bscNetwork, {
      staticNetwork: bscNetwork
    });
    const market = new ethers.Contract(MARKETPLACE_ADDRESS, MARKETPLACE_ABI, provider);

    /**
     * Fetches all whitelisted NFT collections on PancakeSwap Market V1
     */
    async function getAllCollections() {
      const allCollections = [];
      let cursor = 0n;
      const pageSize = 100n;

      while (true) {
        const [collections, nextCursor] = await market.viewCollections(cursor, pageSize);
        allCollections.push(...collections);
        if (collections.length < Number(pageSize) || nextCursor === 0n) break;
        cursor = nextCursor;
      }

      return allCollections;
    }

    /**
     * Queries active listings across all marketplace collections for a seller address
     */
    export async function getActiveListings(sellerAddress, onProgress = () => {}) {
      if (!ethers.isAddress(sellerAddress)) {
        throw new Error("Invalid BNB Chain wallet address.");
      }

      const normalizedSeller = ethers.getAddress(sellerAddress);
      onProgress("Fetching whitelisted collections from marketplace...");
      const collections = await getAllCollections();

      onProgress(`Scanning ${collections.length} collections for active orders...`);
      const activeListings = [];

      // Query collections in small parallel batches to stay fast without overwhelming dRPC
      const CONCURRENCY = 5;
      for (let i = 0; i < collections.length; i += CONCURRENCY) {
        const batch = collections.slice(i, i + CONCURRENCY);

        await Promise.all(
          batch.map(async (collection) => {
            let cursor = 0n;
            const size = 100n;

            while (true) {
              const [tokenIds, askInfo, nextCursor] =
                await market.viewAsksByCollectionAndSeller(
                  collection,
                  normalizedSeller,
                  cursor,
                  size
                );

              for (let j = 0; j < tokenIds.length; j++) {
                activeListings.push({
                  collection,
                  tokenId: tokenIds[j].toString(),
                  priceWei: askInfo[j].price.toString(),
                  priceBnb: ethers.formatEther(askInfo[j].price)
                });
              }

              if (tokenIds.length < Number(size) || nextCursor === 0n) break;
              cursor = nextCursor;
            }
          })
        );
      }

      return activeListings;
    }

    // Wire up UI
    const walletInput = document.getElementById("walletInput");
    const searchBtn = document.getElementById("searchBtn");
    const statusEl = document.getElementById("status");
    const resultsEl = document.getElementById("results");

    searchBtn.addEventListener("click", async () => {
      const address = walletInput.value.trim();
      resultsEl.innerHTML = "";
      searchBtn.disabled = true;

      try {
        const listings = await getActiveListings(address, (msg) => {
          statusEl.textContent = msg;
        });

        statusEl.textContent = `Found ${listings.length} active listing(s).`;

        if (listings.length === 0) {
          resultsEl.innerHTML = "<p>No active orders found for this address.</p>";
          return;
        }

        const rows = listings
          .map(
            (item) => `
            <tr>
              <td class="mono">${item.collection}</td>
              <td class="mono">${item.tokenId}</td>
              <td>${item.priceBnb} BNB</td>
            </tr>`
          )
          .join("");

        resultsEl.innerHTML = `
          <table>
            <thead>
              <tr>
                <th>Collection Address</th>
                <th>Token ID</th>
                <th>Ask Price</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        `;
      } catch (err) {
        statusEl.textContent = `Error: ${err.shortMessage || err.message}`;
      } finally {
        searchBtn.disabled = false;
      }
    });
  </script>
</body>
</html>
