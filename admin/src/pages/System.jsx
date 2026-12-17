import { CircleCheck, CircleX } from 'lucide-react';
import { adminApi } from '../api.js';
import { useLoad } from '../useLoad.js';
import Page, { Card } from '../components/Page.jsx';
import { Stat, Table } from '../components/charts.jsx';
import { bytes, seconds, num, pct } from '../format.js';

const SERVICES = { backend: 'Backend API', mongo: 'MongoDB', redis: 'Redis', ffmpeg: 'FFmpeg', aiService: 'AI service (transcription)' };
const GOOD = new Set(['running', 'connected', 'available']);

export default function System() {
  const state = useLoad(() => adminApi.system(), []);
  return (
    <Page title="System" hint="Whether each part is up, what is waiting in the queues and how loaded the machine is." state={state}>
      {(d) => (
        <div className="space-y-4">
          <Card title="Services">
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" data-testid="services">
              {Object.entries(d.services).map(([key, value]) => {
                const ok = GOOD.has(value);
                return (
                  <li key={key} className="flex items-center gap-2 rounded-lg border border-base-300 p-2 text-sm">
                    {ok ? <CircleCheck size={16} style={{ color: 'var(--status-good)' }} /> : <CircleX size={16} style={{ color: 'var(--status-critical)' }} />}
                    <span className="flex-1">{SERVICES[key] || key}</span>
                    <span className={ok ? 'muted' : 'font-semibold text-error'}>{value}</span>
                  </li>
                );
              })}
            </ul>
            {d.ai && <p className="muted mt-3 text-xs">Transcription model: {d.ai.model} on {d.ai.device}, {d.ai.modelLoaded ? 'loaded' : 'not loaded yet (loads on first use)'}.</p>}
          </Card>
          <Card title="Queues" hint="jobs waiting for a worker">
            <Table testId="queues" rows={Object.entries(d.queues).map(([name, c]) => ({ name, ...(c || {}) }))} columns={[
              { key: 'name', label: 'Queue', render: (q) => (q.name === 'processing' ? 'Analysis' : q.name === 'render' ? 'Previews and exports' : q.name) },
              { key: 'waiting', label: 'Waiting', right: true, render: (q) => num(q.waiting) },
              { key: 'active', label: 'Running now', right: true, render: (q) => num(q.active) },
              { key: 'delayed', label: 'Scheduled', right: true, render: (q) => num(q.delayed) },
              { key: 'failed', label: 'Failed (kept for review)', right: true, render: (q) => num(q.failed) },
            ]} />
          </Card>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Backend running for" value={seconds(d.process.uptimeSeconds)} hint={`Node ${d.process.node}, ${d.process.env}`} />
            <Stat label="Backend memory" value={bytes(d.process.memoryBytes)} />
            <Stat label="Machine memory free" value={bytes(d.machine.memoryFree)} hint={`of ${bytes(d.machine.memoryTotal)}`} />
            <Stat label="CPU load (1 min)" value={d.machine.load[0]} hint={`${d.machine.cores} cores; above ${d.machine.cores} means overloaded`} />
            <Stat label="Disk free" value={d.disk ? bytes(d.disk.free) : '—'} hint={d.disk ? `${pct(d.disk.total - d.disk.free, d.disk.total)} used` : ''} />
            <Stat label="Media folder" value={bytes(d.mediaBytes)} />
            <Stat label="Analytics" value={d.analytics.enabled ? 'On' : 'Off'} hint={`${num(d.analytics.events)} events, kept ${d.analytics.retentionDays} days`} />
            <Stat label="Visitor location from" value={d.analytics.location.startsWith('GeoIP') ? 'GeoIP file' : 'Proxy headers'} hint={d.analytics.location} />
          </div>
        </div>
      )}
    </Page>
  );
}
