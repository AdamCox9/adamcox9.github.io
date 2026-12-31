export const BSC_CHAIN_ID = 56;
export const BSC_CHAIN_HEX = '0x38';

export const CONTRACTS = {
  PANCAKE_BUNNIES: '0xdf7952b35f24acf7fc0487d01c8d5690a60dba07',
  NFT_MARKET_V1: '0x17539cCa21C7933Df5c980172d22659B8C345C5A',
};

export const RPC_URLS = [
  'https://bsc.drpc.org',
  'https://bsc-dataseed.binance.org/',
];

export const MARKET_V1_ABI = [
  'function viewAsksByCollectionAndTokenIds(address collection, uint256[] calldata tokenIds) view returns (bool[] memory, tuple(address seller, uint256 price)[] memory)',
  'function buyTokenUsingBNB(address _collection, uint256 _tokenId) payable',
  'function cancelAskOrder(address _collection, uint256 _tokenId)',
];
