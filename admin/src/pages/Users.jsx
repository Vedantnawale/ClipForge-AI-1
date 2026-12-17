import { useState } from 'react';
import { adminApi, errorMessage } from '../api.js';
import { useLoad } from '../useLoad.js';
import Page, { Card } from '../components/Page.jsx';
import { Table } from '../components/charts.jsx';
import { num, bytes, date, dateTime } from '../format.js';

export default function Users({ me }) {
  const state = useLoad(() => adminApi.users(), []);
  const [find, setFind] = useState('');
  const [note, setNote] = useState('');
  const setRole = async (u, role) => {
    if (!window.confirm(role === 'admin' ? `Make ${u.email} an admin? They will see everything in this panel.` : `Remove the admin role from ${u.email}?`)) return;
    try { await adminApi.setRole(u.id, role); setNote(''); state.reload(); } catch (e) { setNote(errorMessage(e)); }
  };
  return (
    <Page title="Users" hint="Every account, what it has made and how much disk it uses." state={state}>
      {(users) => {
        const q = find.trim().toLowerCase();
        const rows = q ? users.filter((u) => `${u.email} ${u.displayName}`.toLowerCase().includes(q)) : users;
        return (
          <Card title={`${num(rows.length)} ${rows.length === 1 ? 'account' : 'accounts'}`}>
            <input className="input input-bordered input-sm mb-3 w-full max-w-xs" placeholder="Find by name or email" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a user" />
            {note && <div className="alert alert-error mb-3 text-sm">{note}</div>}
            <Table testId="users-table" rows={rows} columns={[
              { key: 'email', label: 'Account', render: (u) => <div><div className="font-medium">{u.displayName}{u.role === 'admin' && <span className="badge badge-primary badge-sm ml-2">admin</span>}</div><div className="muted text-xs">{u.email}</div></div> },
              { key: 'createdAt', label: 'Joined', render: (u) => date(u.createdAt) },
              { key: 'lastSeen', label: 'Last seen', render: (u) => (u.lastSeen ? dateTime(u.lastSeen) : <span className="muted">not tracked yet</span>) },
              { key: 'projects', label: 'Projects', right: true, render: (u) => num(u.projects) },
              { key: 'clips', label: 'Clips', right: true, render: (u) => num(u.clips) },
              { key: 'exports', label: 'Exports', right: true, render: (u) => num(u.exports) },
              { key: 'storageBytes', label: 'Disk', right: true, render: (u) => bytes(u.storageBytes) },
              { key: 'role', label: '', render: (u) => (u.id === me.id ? <span className="muted text-xs">you</span> : <button type="button" className="btn btn-ghost btn-xs" onClick={() => setRole(u, u.role === 'admin' ? 'user' : 'admin')}>{u.role === 'admin' ? 'Remove admin' : 'Make admin'}</button>) },
            ]} />
          </Card>
        );
      }}
    </Page>
  );
}
