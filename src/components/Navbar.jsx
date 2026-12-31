import { NavLink } from 'react-router-dom';
import { useWallet } from '../context/WalletContext';

function shortAddr(addr) {
  return addr ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : '';
}

export default function Navbar() {
  const { account, connect, disconnect, error } = useWallet();

  return (
    <nav className="navbar">
      <div className="nav-inner">
        <div className="nav-brand">
          🐇 lolbunny<span>.fun</span>
        </div>
        <div className="nav-links">
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
            Bunny Races
          </NavLink>
          <NavLink to="/market" className={({ isActive }) => (isActive ? 'nav-link active' : 'nav-link')}>
            Marketplace
          </NavLink>
        </div>
        <div className="nav-wallet">
          {account ? (
            <button className="btn-secondary mono" onClick={disconnect} title="Click to disconnect">
              {shortAddr(account)}
            </button>
          ) : (
            <button className="btn-primary" onClick={connect}>
              Connect Wallet
            </button>
          )}
        </div>
      </div>
      {error && <div className="nav-error">{error}</div>}
    </nav>
  );
}
