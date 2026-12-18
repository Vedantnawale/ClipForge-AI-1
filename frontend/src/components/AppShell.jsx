import { useEffect } from 'react';
import { NavLink, Link, Outlet, useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { Clapperboard, LayoutDashboard, Plus, Download, Settings, LogOut, Sun, Moon, Wifi, WifiOff, Menu } from 'lucide-react';
import { logout } from '../store/authSlice.js';
import { setTheme } from '../store/uiSlice.js';
import { useRealtimeConnection } from '../realtime/useRealtime.js';
import Toasts from './Toasts.jsx';

const NAV = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/new', label: 'New project', icon: Plus },
  { to: '/app/exports', label: 'Exports', icon: Download },
  { to: '/app/settings', label: 'Settings', icon: Settings },
];

export function useTheme() {
  const theme = useSelector((s) => s.ui.theme);
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'clipforgeLight' : 'clipforge');
  }, [theme]);
  return theme;
}

export function ThemeToggle() {
  const dispatch = useDispatch();
  const theme = useTheme();
  return (
    <button className="btn btn-ghost btn-sm btn-circle" onClick={() => dispatch(setTheme(theme === 'light' ? 'dark' : 'light'))} aria-label="Toggle theme" title="Toggle theme">
      {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
    </button>
  );
}

export function Logo({ className = '' }) {
  return (
    <Link to="/" className={`flex items-center gap-2 whitespace-nowrap font-bold ${className}`}>
      <span className="rounded-lg bg-primary/15 p-1.5 text-primary"><Clapperboard size={20} /></span>
      <span>ClipForge <span className="gradient-text">AI</span></span>
    </Link>
  );
}

export default function AppShell() {
  useRealtimeConnection();
  const user = useSelector((s) => s.auth.user);
  const connected = useSelector((s) => s.ui.socketConnected);
  const dispatch = useDispatch();
  const navigate = useNavigate();

  const onLogout = async () => {
    await dispatch(logout());
    navigate('/login');
  };

  const links = NAV.map((n) => (
    <li key={n.to}>
      <NavLink to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'active' : '')}>
        <n.icon size={18} /> {n.label}
      </NavLink>
    </li>
  ));

  return (
    <div className="drawer lg:drawer-open min-h-screen">
      <input id="cf-drawer" type="checkbox" className="drawer-toggle" />
      <div className="drawer-content flex min-h-screen flex-col">
        <header className="sticky top-0 z-30 border-b border-base-300 bg-base-100/90 backdrop-blur">
          <div className="flex h-14 items-center gap-1 px-2 sm:gap-3 sm:px-4">
            <label htmlFor="cf-drawer" className="btn btn-ghost btn-sm btn-square lg:hidden" aria-label="Open menu"><Menu size={18} /></label>
            <Logo className="lg:hidden" />
            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
              <span className={`tooltip tooltip-left ${connected ? 'text-success' : 'text-base-content/40'}`} data-tip={connected ? 'Live updates connected' : 'Live updates offline (polling)'}>
                {connected ? <Wifi size={16} /> : <WifiOff size={16} />}
              </span>
              <ThemeToggle />
              <div className="dropdown dropdown-end">
                <div tabIndex={0} role="button" className="btn btn-ghost btn-sm gap-2 px-1 sm:px-3">
                  <span className="avatar placeholder"><span className="w-7 rounded-full bg-primary text-primary-content text-xs">{(user?.displayName || '?').slice(0, 1).toUpperCase()}</span></span>
                  <span className="hidden sm:inline">{user?.displayName}</span>
                </div>
                <ul tabIndex={0} className="menu dropdown-content z-40 mt-2 w-52 rounded-box border border-base-300 bg-base-200 p-2 shadow-lg">
                  <li className="menu-title text-xs">{user?.email}</li>
                  <li><Link to="/app/settings"><Settings size={16} /> Settings</Link></li>
                  <li><button onClick={onLogout}><LogOut size={16} /> Log out</button></li>
                </ul>
              </div>
            </div>
          </div>
        </header>
        <main className="flex-1"><Outlet /></main>
        <Toasts />
      </div>
      <aside className="drawer-side z-40">
        <label htmlFor="cf-drawer" className="drawer-overlay" aria-label="Close menu" />
        <div className="flex min-h-full w-64 flex-col border-r border-base-300 bg-base-200">
          <div className="flex h-14 items-center px-5"><Logo /></div>
          <ul className="menu gap-1 px-3">{links}</ul>
          <div className="mt-auto p-4 text-xs text-base-content/50">
            Local-first · CPU-only · No watermarks
          </div>
        </div>
      </aside>
    </div>
  );
}
