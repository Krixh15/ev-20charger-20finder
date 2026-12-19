import { BrowserRouter, Route, Routes } from "react-router-dom";
import Index from "./pages/Index";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import ChargerDetail from "./pages/ChargerDetail";
import Bookings from "./pages/Bookings";
import HostDashboard from "./pages/HostDashboard";
import HostWallet from "./pages/HostWallet";
import NotFound from "./pages/NotFound";
import { ThemeProvider } from "./hooks/use-theme";
import { AuthProvider } from "./hooks/use-auth";
import { Navbar } from "./components/Navbar";

function App() {
  return (
    <ThemeProvider defaultTheme="light" storageKey="evcharge-theme">
      <AuthProvider>
        <BrowserRouter>
          <div className="min-h-screen bg-background text-foreground">
            <Navbar />
            <Routes>
              <Route path="/" element={<Index />} />
              <Route path="/login" element={<Login />} />
              <Route path="/signup" element={<Signup />} />
              <Route path="/chargers/:id" element={<ChargerDetail />} />
              <Route path="/bookings" element={<Bookings />} />
              <Route path="/host" element={<HostDashboard />} />
              <Route path="/host/wallet" element={<HostWallet />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </div>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
