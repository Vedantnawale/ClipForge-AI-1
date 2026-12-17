import { adminApi } from '../api.js';
import { useLoad } from '../useLoad.js';
import Page, { Card } from '../components/Page.jsx';
import { Stat, BarList, Table } from '../components/charts.jsx';
import { bytes, date, pct } from '../format.js';

export default function Storage() {
  const state = useLoad(() => adminApi.storage(), []);
  return (
    <Page title="Storage" hint="Disk used by the media folder, read from the files themselves (refreshed at most once a minute)." state={state}>
      {(d) => (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Media folder" value={bytes(d.total)} />
            <Stat label="Free on the disk" value={d.disk ? bytes(d.disk.free) : '—'} hint={d.disk ? `${pct(d.disk.total - d.disk.free, d.disk.total)} of ${bytes(d.disk.total)} used` : ''} />
            <Stat label="Projects" value={d.projects.length} />
            <Stat label="Not tied to a project" value={bytes(d.other)} hint="backups, temporary files, deleted projects" />
          </div>
          <Card title="By user">
            <BarList rows={d.users.map((u) => ({ name: u.email, value: u.total, note: `${u.projects} ${u.projects === 1 ? 'project' : 'projects'}` }))} format={bytes} empty="No projects yet." />
          </Card>
          <Card title="By project" hint="largest first">
            <Table testId="storage-projects" rows={d.projects} empty="No projects yet." columns={[
              { key: 'title', label: 'Project', render: (p) => <div><div className="font-medium">{p.title}</div><div className="muted text-xs">{p.ownerEmail} · {date(p.createdAt)}</div></div> },
              { key: 'sources', label: 'Source video', right: true, render: (p) => bytes(p.sources) },
              { key: 'previews', label: 'Previews', right: true, render: (p) => bytes(p.previews) },
              { key: 'exports', label: 'Exports', right: true, render: (p) => bytes(p.exports) },
              { key: 'assets', label: 'Overlays & music', right: true, render: (p) => bytes(p.assets) },
              { key: 'total', label: 'Total', right: true, render: (p) => <b>{bytes(p.total)}</b> },
            ]} />
          </Card>
        </div>
      )}
    </Page>
  );
}
