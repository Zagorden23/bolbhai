import { useEffect } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AppProvider, useApp } from './context/AppContext.jsx';
import AppShell from './components/AppShell.jsx';
import Sky from './components/Sky.jsx';
import { BrandName, LogoMark } from './components/Logo.jsx';
import Landing from './pages/Landing.jsx';
import AuthPage from './pages/AuthPage.jsx';
import Workspace from './pages/Workspace.jsx';
import KarjakStudio from './pages/KarjakStudio.jsx';
import Autopilot from './pages/Autopilot.jsx';
import Library from './pages/Library.jsx';
import Insights from './pages/Insights.jsx';
import Settings from './pages/Settings.jsx';
import { startTilt } from './lib/tilt.js';

function BootScreen({ label = 'Warming up your workspace…' }) {
  return (
    <div className="boot-screen" role="status" aria-live="polite">
      <div className="boot-glow" aria-hidden="true" />
      <div className="boot-mark">
        <LogoMark size={58} glow />
      </div>
      <div className="boot-word">
        <BrandName />
      </div>
      <div className="boot-bar" aria-hidden="true">
        <span />
      </div>
      <p>{label}</p>
    </div>
  );
}

function RequireAuth() {
  const { user, booting } = useApp();
  const location = useLocation();
  if (booting) return <BootScreen />;
  if (!user) {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return <Outlet />;
}

function PublicAuth({ mode }) {
  const { user, booting } = useApp();
  const location = useLocation();
  if (booting) return <BootScreen label="Checking your session…" />;
  if (user) {
    const from = location.state?.from;
    const dest =
      typeof from === 'string' && from.startsWith('/') && !from.startsWith('/login') && !from.startsWith('/signup')
        ? from
        : '/app';
    return <Navigate to={dest} replace />;
  }
  return <AuthPage mode={mode} />;
}

function Fallback() {
  const { user, booting } = useApp();
  if (booting) return <BootScreen />;
  return <Navigate to={user ? '/app' : '/'} replace />;
}

function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (!hash) window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

export default function App() {
  useEffect(startTilt, []);
  return (
    <BrowserRouter>
      <AppProvider>
        <Sky />
        <ScrollToTop />
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<PublicAuth mode="signin" />} />
          <Route path="/signup" element={<PublicAuth mode="signup" />} />
          <Route element={<RequireAuth />}>
            <Route element={<AppShell />}>
              <Route path="/app" element={<Workspace />} />
              <Route path="/app/c/:id" element={<Workspace />} />
              <Route path="/karjak" element={<KarjakStudio />} />
              <Route path="/autopilot" element={<Autopilot />} />
              <Route path="/library" element={<Library />} />
              <Route path="/insights" element={<Insights />} />
              <Route path="/settings" element={<Settings />} />
            </Route>
          </Route>
          <Route path="*" element={<Fallback />} />
        </Routes>
      </AppProvider>
    </BrowserRouter>
  );
}
