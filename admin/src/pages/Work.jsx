import { adminApi } from '../api.js';
import { useLoad } from '../useLoad.js';
import Page, { Card } from '../components/Page.jsx';
import { Stat, DayBars, Table } from '../components/charts.jsx';
import { num, seconds, dateTime, shortDay, pct } from '../format.js';

const NAMES = { analyze: 'Analysis (transcribe + find clips)', regenerate: 'Regenerate clips', preview: 'Clip preview', export: 'Clip export', 'composition-preview': 'Timeline preview', 'composition-export': 'Timeline export', import: 'Import from link', proxy: 'Editing copy' };

export default function Work({ days, onDays }) {
  const state = useLoad(() => adminApi.jobs(days), [days]);
  return (
    <Page title="Work" hint="Analysis, preview and export jobs: how many ran, how many failed and how long they took." days={days} onDays={onDays} state={state}>
      {(d) => {
        const sum = (k) => d.types.reduce((a, t) => a + t[k], 0);
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Jobs" value={num(d.total)} />
              <Stat label="Finished" value={num(sum('completed'))} hint={pct(sum('completed'), d.total)} />
              <Stat label="Failed" value={num(sum('failed'))} hint={pct(sum('failed'), d.total)} />
              <Stat label="Cancelled" value={num(sum('cancelled'))} />
            </div>
            <Card title="Jobs per day">
              <DayBars rows={d.byDay} formatDay={shortDay} series={[{ key: 'completed', label: 'Finished', color: 'var(--status-good)' }, { key: 'failed', label: 'Failed', color: 'var(--status-critical)' }, { key: 'other', label: 'Cancelled or running', color: 'var(--status-neutral)' }]} empty="No jobs in this period." />
            </Card>
            <Card title="By kind of job" hint="times are for finished jobs">
              <Table testId="job-types" rows={d.types} empty="No jobs in this period." columns={[
                { key: 'type', label: 'Job', render: (t) => NAMES[t.type] || t.type },
                { key: 'total', label: 'Ran', right: true, render: (t) => num(t.total) },
                { key: 'completed', label: 'Finished', right: true, render: (t) => num(t.completed) },
                { key: 'failed', label: 'Failed', right: true, render: (t) => (t.failed ? <span className="text-error">{num(t.failed)}</span> : '0') },
                { key: 'cancelled', label: 'Cancelled', right: true, render: (t) => num(t.cancelled) },
                { key: 'medianSeconds', label: 'Typical time', right: true, render: (t) => (t.completed ? seconds(t.medianSeconds) : '—') },
                { key: 'p95Seconds', label: '95% finish within', right: true, render: (t) => (t.completed ? seconds(t.p95Seconds) : '—') },
                { key: 'maxSeconds', label: 'Longest', right: true, render: (t) => (t.completed ? seconds(t.maxSeconds) : '—') },
              ]} />
            </Card>
            <Card title="Latest failed jobs" hint="all time, newest first">
              <Table testId="job-failures" rows={d.failures} empty="No failed jobs." columns={[
                { key: 'at', label: 'When', render: (f) => dateTime(f.at) },
                { key: 'type', label: 'Job', render: (f) => NAMES[f.type] || f.type },
                { key: 'project', label: 'Project' },
                { key: 'user', label: 'User' },
                { key: 'message', label: 'Error', wrap: true, render: (f) => <span className="text-xs">{f.message || '(no message)'}</span> },
              ]} />
            </Card>
          </div>
        );
      }}
    </Page>
  );
}
