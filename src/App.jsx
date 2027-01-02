import { HashRouter, Routes, Route } from 'react-router-dom';
import { WalletProvider } from './context/WalletContext';
import Navbar from './components/Navbar';
import Leaderboard from './pages/Leaderboard';
import Marketplace from './pages/Marketplace';

export default function App() {
  return (
    <WalletProvider>
      <HashRouter>
        <Navbar />
        <Routes>
          <Route path="/" element={<Leaderboard />} />
          <Route path="/market" element={<Marketplace />} />
        </Routes>
      </HashRouter>
      <footer className="mt-12 border-t border-slate-800 pt-6 pb-8 text-center text-xs text-slate-400">
        lolbunny.fun • Contract: 0xdf7952b35f24acf7fc0487d01c8d5690a60dba07 • Powered by static SQLite + sql.js
        <br />
        <span className="mt-1 inline-block text-slate-500">
          Build <code className="text-slate-300">{__COMMIT_HASH__}</code> • {__BUILD_TIME__}
        </span>
      </footer>
    </WalletProvider>    
  );
}
