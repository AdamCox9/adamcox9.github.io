import { HashRouter, Routes, Route } from 'react-router-dom';
import { WalletProvider } from './context/WalletContext';
import Navbar from './components/Navbar';
import Leaderboard from './pages/Leaderboard';
import Marketplace from './pages/Marketplace';
import Footer from './components/Footer';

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
      <Footer />
    </WalletProvider>
    
  );
}
