import { adminApi } from '../api.js';
import { useLoad } from '../useLoad.js';
import Page, { Card } from '../components/Page.jsx';
import { Stat, DayBars } from '../components/charts.jsx';
import { num, bytes, shortDay } from '../format.js';

export default function Overview({ days, onDays }) {
  const state = useLoad(() => adminApi.overview(days), [days]);
  return (
    <Page title="Overview" hint="Totals for the whole app, and what happened in the chosen period." days={days} onDays={onDays} state={state}>
      {(d) => {
        const jobs = d.period.jobs || {};
        const jobTotal = Object.values(jobs).reduce((a, b) => a + b, 0);
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5" data-testid="totals">
              <Stat label="Users" value={num(d.totals.users)} hint={`${num(d.period.newUsers)} new in this period`} />
              <Stat label="Projects" value={num(d.totals.projects)} />
              <Stat label="Clips" value={num(d.totals.clips)} />
              <Stat label="Finished exports" value={num(d.totals.exports)} />
              <Stat label="Disk used by media" value={bytes(d.totals.storageBytes)} />
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Visitors" value={num(d.period.visitors)} hint="different browsers in this period" />
              <Stat label="Page views" value={num(d.period.pageviews)} />
              <Stat label="Jobs run" value={num(jobTotal)} hint={`${num(jobs.completed || 0)} finished`} />
              <Stat label="Jobs failed" value={num(jobs.failed || 0)} hint={`${num(jobs.cancelled || 0)} cancelled`} />
            </div>
            <Card title="New accounts per day">
              <DayBars rows={d.signupsByDay.map((r) => ({ day: r.day, count: r.count }))} series={[{ key: 'count', label: 'New accounts', color: 'var(--series-1)' }]} formatDay={shortDay} empty="No new accounts in this period." />
            </Card>
          </div>
        );
      }}
    </Page>
  );
}
