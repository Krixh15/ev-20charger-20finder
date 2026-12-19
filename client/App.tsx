import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import Index from "./pages/Index";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import NotFound from "./pages/NotFound";
import { ThemeProvider } from "./hooks/use-theme";
import { AuthProvider } from "./hooks/use-auth";
import { Navbar } from "./components/Navbar";

function RoutePlaceholder({ title, description }: { title: string; description: string }) {
  return (
    <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] w-full max-w-3xl items-center justify-center px-4 py-16">
      <div className="w-full animate-fade-up rounded-3xl surface-hairline bg-card p-10 text-center shadow-apple">
        <h1 className="text-2xl font-semibold tracking-display text-foreground">{title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{description}</p>
        <Link
          to="/"
          className="mt-6 inline-flex h-10 items-center rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground transition-all ease-apple hover:brightness-105"
        >
          Back to explorer
        </Link>
      </div>
    </main>
  );
}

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
              <Route
                path="/chargers/:id"
                element={
                  <RoutePlaceholder
                    title="Charger Details"
                    description="Hourly slot booking and checkout are coming next."
                  />
                }
              />
              <Route
                path="/bookings"
                element={
                  <RoutePlaceholder
                    title="My Bookings"
                    description="Your upcoming and past charging sessions will appear here."
                  />
                }
              />
              <Route
                path="/host"
                element={
                  <RoutePlaceholder
                    title="Host Dashboard"
                    description="Manage your private chargers and incoming bookings here."
                  />
                }
              />
              <Route
                path="/host/wallet"
                element={
                  <RoutePlaceholder
                    title="Host Wallet"
                    description="Track your earnings and request payouts here."
                  />
                }
              />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </div>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
