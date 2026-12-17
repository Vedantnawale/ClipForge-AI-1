import { adminApi } from '../api.js';
import { useLoad } from '../useLoad.js';
import Page, { Card } from '../components/Page.jsx';
import { Stat, BarList, DayBars, Funnel, Table } from '../components/charts.jsx';
import { num, seconds, shortDay, country, place, pct } from '../format.js';

const FEATURES = { 'spell-check': 'Spelling check', 'find-replace': 'Find and replace', 'clip-template': 'Clip template applied', 'cover-download': 'Cover downloaded', 'clip-duplicate': 'Clip duplicated', 'find-pauses': 'Pauses found', 'export-clip': 'Export started' };
const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export default function Analytics({ days, onDays }) {
  const state = useLoad(() => adminApi.analytics(days), [days]);
  return (
    <Page title="Visitors" hint="Where people come from, what they use and how far they get. Counted per browser; no IP address is stored." days={days} onDays={onDays} state={state}>
      {(d) => (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Visitors" value={num(d.totals.visitors)} hint="different browsers" />
            <Stat label="Visits" value={num(d.totals.sessions)} hint="one per browser tab session" />
            <Stat label="Page views" value={num(d.totals.pageviews)} />
          </div>
          <Card title="Page views per day" hint="hover a day for its visitors">
            <DayBars rows={d.byDay.map((r) => ({ day: r.day, pageviews: r.pageviews, extra: `Visitors: ${num(r.visitors)}` }))} series={[{ key: 'pageviews', label: 'Page views', color: 'var(--series-1)' }]} formatDay={shortDay} empty="No visits recorded in this period yet." />
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Where visits came from" hint="by first page of each visit">
              <BarList rows={d.sources.map((s) => ({ name: s.name === 'direct' ? 'Direct (typed the address or no referrer)' : s.name, value: s.visits, note: `${num(s.visitors)} ${s.visitors === 1 ? 'visitor' : 'visitors'}` }))} unit="visits" />
            </Card>
            <Card title="Linking pages">
              <BarList rows={d.referrers.map((r) => ({ name: r.name, value: r.visits }))} unit="visits" empty="No visits from other sites in this period." />
            </Card>
          </div>
          {d.campaigns.length > 0 && (
            <Card title="Tagged links (utm)" hint="links you shared with utm_source / utm_medium / utm_campaign">
              <Table testId="campaigns" rows={d.campaigns.map((c) => ({ ...c, id: `${c.campaign}|${c.medium}|${c.source}` }))} columns={[{ key: 'campaign', label: 'Campaign' }, { key: 'source', label: 'Source' }, { key: 'medium', label: 'Medium' }, { key: 'visits', label: 'Visits', right: true, render: (c) => num(c.visits) }]} />
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Countries" hint="visitors"><BarList rows={d.countries.map((c) => ({ name: country(c.name), value: c.visitors }))} empty="No location yet: it needs a proxy that adds the country (Cloudflare) or a GeoIP file." /></Card>
            <Card title="Cities" hint="visitors"><BarList rows={d.cities.map((c) => ({ name: place(c.name), value: c.visitors }))} empty="No city data in this period." /></Card>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Device" hint="visitors"><BarList rows={d.devices.map((x) => ({ name: cap(x.name), value: x.visitors, note: pct(x.visitors, d.totals.visitors) }))} /></Card>
            <Card title="Browser" hint="visitors"><BarList rows={d.browsers.map((x) => ({ name: x.name, value: x.visitors }))} /></Card>
            <Card title="Operating system" hint="visitors"><BarList rows={d.systems.map((x) => ({ name: x.name, value: x.visitors }))} /></Card>
          </div>

          <Card title="Pages" hint="most viewed first">
            <Table testId="pages" rows={d.pages} empty="No page views in this period." columns={[
              { key: 'path', label: 'Page', render: (p) => <code className="text-xs">{p.path}</code> },
              { key: 'views', label: 'Views', right: true, render: (p) => num(p.views) },
              { key: 'visitors', label: 'Visitors', right: true, render: (p) => num(p.visitors) },
              { key: 'avgSeconds', label: 'Average time', right: true, render: (p) => (p.avgSeconds ? seconds(p.avgSeconds) : '—') },
              { key: 'exits', label: 'Left the site here', right: true, render: (p) => `${num(p.exits)} (${pct(p.exits, p.views)})` },
            ]} />
          </Card>

          <Card title="Funnel" hint="visitors in this period, then the accounts created in it and how far they got (accounts made before tracking was on can outnumber visitors)">
            <Funnel steps={d.funnel} />
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="What saved clips use" hint={`all ${num(d.features.clipTotal)} clips, all time`}>
              <BarList rows={d.features.saved.map((f) => ({ name: f.name, value: f.clips, note: pct(f.clips, d.features.clipTotal) }))} unit="clips" />
            </Card>
            <Card title="Editor actions" hint="times used in this period">
              <BarList rows={d.features.used.map((f) => ({ name: FEATURES[f.name] || f.name, value: f.uses, note: `${num(f.people)} ${f.people === 1 ? 'person' : 'people'}` }))} unit="uses" empty="No tracked editor actions in this period." />
            </Card>
          </div>
        </div>
      )}
    </Page>
  );
}
