import { useEffect, useState } from 'react';
import { LayoutDashboard, Users as UsersIcon, Cog, HardDrive, Activity, ChartNoAxesColumn, LogOut, ShieldCheck } from 'lucide-react';
import { adminApi, errorMessage } from './api.js';
import Overview from './pages/Overview.jsx';
import Users from './pages/Users.jsx';
import Work from './pages/Work.jsx';
import Storage from './pages/Storage.jsx';
import System from './pages/System.jsx';
import Analytics from './pages/Analytics.jsx';

const PAGES = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'visitors', label: 'Visitors', icon: ChartNoAxesColumn },
  { id: 'users', label: 'Users', icon: UsersIcon },
  { id: 'work', label: 'Work', icon: Cog },
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'system', label: 'System', icon: Activity },
];
const pageFromHash = () => { const id = window.location.hash.replace('#', ''); return PAGES.some((p) => p.id === id) ? id : 'overview'; };

function Login({ onDone, notice }) {
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(notice || '');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await adminApi.login(form.email, form.password);
      onDone(await adminApi.me());
    } catch (err) {
      setError(err?.response?.status === 403 ? 'This account is not an admin.' : errorMessage(err));
    } finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <form onSubmit={submit} className="card-surface w-full max-w-sm space-y-3" data-testid="login">
        <div className="flex items-center gap-2 text-lg font-semibold"><ShieldCheck size={20} className="text-primary" /> ClipForge Admin</div>
        <p className="muted text-sm">Sign in with an admin account of the app.</p>
        {error && <div className="alert alert-error text-sm">{error}</div>}
        <label className="form-control"><span className="label-text mb-1 text-xs">Email</span><input className="input input-bordered input-sm" type="email" autoComplete="username" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label className="form-control"><span className="label-text mb-1 text-xs">Password</span><input className="input input-bordered input-sm" type="password" autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
        <button type="submit" className="btn btn-primary btn-sm w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  );
}

export default function App() {
  const [me, setMe] = useState(undefined); // undefined = checking, null = signed out
  const [notice, setNotice] = useState('');
  const [page, setPage] = useState(pageFromHash);
  const [days, setDays] = useState(30);

  useEffect(() => {
    adminApi.me().then(setMe).catch((e) => { setNotice(e?.response?.status === 403 ? 'You are signed in to the app, but this account is not an admin.' : ''); setMe(null); });
    const onHash = () => setPage(pageFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const go = (id) => { window.location.hash = id; setPage(id); };
  const logout = async () => { await adminApi.logout().catch(() => {}); setNotice(''); setMe(null); };

  if (me === undefined) return <p className="muted p-10 text-center text-sm">Checking your session…</p>;
  if (!me) return <Login onDone={setMe} notice={notice} />;

  return (
    <div className="flex min-h-full flex-col md:flex-row">
      <aside className="border-b border-base-300 bg-base-200/60 p-3 md:min-h-screen md:w-56 md:border-b-0 md:border-r">
        <div className="mb-3 flex items-center gap-2 px-2 font-semibold"><ShieldCheck size={18} className="text-primary" /> ClipForge Admin</div>
        <nav className="flex flex-wrap gap-1 md:flex-col" aria-label="Sections">
          {PAGES.map((p) => (
            <button key={p.id} type="button" onClick={() => go(p.id)} aria-current={page === p.id ? 'page' : undefined} className={`btn btn-sm justify-start gap-2 ${page === p.id ? 'btn-primary' : 'btn-ghost'}`}>
              <p.icon size={15} /> {p.label}
            </button>
          ))}
        </nav>
        <div className="mt-4 border-t border-base-300 px-2 pt-3 text-xs">
          <div className="truncate font-medium">{me.displayName}</div>
          <div className="muted truncate">{me.email}</div>
          <button type="button" className="btn btn-ghost btn-xs mt-2 gap-1 px-0" onClick={logout}><LogOut size={12} /> Sign out</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-6">
        {page === 'overview' && <Overview days={days} onDays={setDays} />}
        {page === 'visitors' && <Analytics days={days} onDays={setDays} />}
        {page === 'users' && <Users me={me} />}
        {page === 'work' && <Work days={days} onDays={setDays} />}
        {page === 'storage' && <Storage />}
        {page === 'system' && <System />}
      </main>
    </div>
  );
}
