import { ArrowRight, Briefcase, Inbox, Plus, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router";

import { Badge } from "../ui/Badge";
import { Button, type ButtonSize, type ButtonVariant } from "../ui/Button";
import { Chip, type ChipTone } from "../ui/Chip";
import { ContextPanel } from "../ui/ContextPanel";
import { DataTable, type Column } from "../ui/DataTable";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { Input, Select, Textarea } from "../ui/Field";
import { DayLabel, FeedRow } from "../ui/FeedRow";
import { IconButton } from "../ui/IconButton";
import { Score } from "../ui/Score";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Sheet } from "../ui/Sheet";
import { Skeleton, SkeletonList } from "../ui/Skeleton";
import { Stat, StatStrip } from "../ui/StatStrip";
import { STATUS_WORD, StatusChip, type Status } from "../ui/Status";
import { Switch } from "../ui/Switch";
import { Tabs } from "../ui/Tabs";
import { useToast } from "../ui/Toast";
import { Tooltip } from "../ui/Tooltip";
import "./dev.css";

const VARIANTS: ButtonVariant[] = ["primary", "secondary", "ghost", "danger"];
const SIZES: ButtonSize[] = ["sm", "md", "lg"];
const CHIP_TONES: ChipTone[] = ["neutral", "outline", "muted", "accent-soft", "accent", "info", "attention", "danger"];
const STATUSES = Object.keys(STATUS_WORD) as Status[];

type Row = { id: string; role: string; company: string; fit: number; status: string };
const ROWS: Row[] = [
  { id: "1", role: "Backend engineer", company: "Northwind", fit: 82, status: "Applied" },
  { id: "2", role: "Platform engineer", company: "Contoso", fit: 61, status: "New" },
  { id: "3", role: "Support engineer", company: "Fabrikam", fit: 38, status: "Skipped" },
];
const COLUMNS: Column<Row>[] = [
  { key: "role", header: "Role", grow: true, cell: (row) => `${row.role} · ${row.company}` },
  { key: "status", header: "Status", cell: (row) => <Chip tone={row.status === "Applied" ? "accent-soft" : row.status === "Skipped" ? "muted" : "outline"}>{row.status}</Chip> },
  { key: "fit", header: "Fit", numeric: true, cell: (row) => <Score value={row.fit} scale="job" /> },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="dev-section">
      <h2 className="section-title">{title}</h2>
      {children}
    </section>
  );
}

/** Every primitive in every state. Reachable at /dev/ui; switch the theme from the sidebar. */
export default function DevUi() {
  const toast = useToast();
  const [segment, setSegment] = useState("a");
  const [on, setOn] = useState(true);
  const [dialog, setDialog] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [panel, setPanel] = useState(false);
  const [selected, setSelected] = useState<string | null>("1");

  return (
    <div className="scroll">
      <div className="column wide dev">
        <h1 className="page-title">UI reference</h1>
        <p className="quiet">Every primitive in every state. Use the theme button in the sidebar to check both themes.</p>

        <Section title="Button">
          {VARIANTS.map((variant) => (
            <div key={variant} className="dev-row">
              <span className="mono dev-label">{variant}</span>
              {SIZES.map((size) => (
                <Button key={size} variant={variant} size={size} icon={Plus}>{size}</Button>
              ))}
              <Button variant={variant} loading>Loading</Button>
              <Button variant={variant} disabled>Disabled</Button>
            </div>
          ))}
        </Section>

        <Section title="IconButton and Tooltip">
          <div className="dev-row">
            <IconButton icon={Trash2} label="Discard" shortcut="←" />
            <IconButton icon={Plus} label="Add" size="sm" />
            <IconButton icon={Trash2} label="Disabled" disabled />
            <Tooltip label="Any element can carry one"><span className="mono">hover or focus me</span></Tooltip>
          </div>
        </Section>

        <Section title="Input, Textarea, Select, Switch">
          <div className="dev-grid">
            <Input placeholder="Default" aria-label="Default" />
            <Input defaultValue="With a value" aria-label="With a value" />
            <Input defaultValue="Invalid" invalid aria-label="Invalid" />
            <Input placeholder="Disabled" disabled aria-label="Disabled" />
            <Textarea placeholder="Textarea" aria-label="Textarea" />
            <Select aria-label="Select" defaultValue="b"><option value="a">First option</option><option value="b">Second option</option></Select>
          </div>
          <div className="dev-row">
            <Switch checked={on} label="Switch" onChange={setOn} />
            <Switch checked={false} label="Off" onChange={() => undefined} />
          </div>
        </Section>

        <Section title="Chip, Badge, Score">
          <div className="dev-row">
            {CHIP_TONES.map((tone) => <Chip key={tone} tone={tone}>{tone}</Chip>)}
          </div>
          <div className="dev-row">
            <Badge count={3} /><Badge count={12} tone="attention" />
            <Score value={9.1} scale="draft" /><Score value={6.4} scale="draft" /><Score value={3.2} scale="draft" />
            <Score value={82} scale="job" /><Score value={61} scale="job" /><Score value={38} scale="job" />
          </div>
        </Section>

        <Section title="StatusDot and StatusChip">
          <div className="dev-row">
            {STATUSES.map((status) => <StatusChip key={status} status={status} />)}
            <StatusChip status="failed" detail="Could not reach the form" />
          </div>
        </Section>

        <Section title="Tabs and SegmentedControl">
          <MemoryRouter initialEntries={["/queue"]}>
            <Tabs label="Example" items={[{ to: "/stream", label: "Stream" }, { to: "/queue", label: "Queue", count: 4 }, { to: "/runs", label: "Runs" }]} />
          </MemoryRouter>
          <div className="dev-row">
            <SegmentedControl label="Example" value={segment} onChange={setSegment} options={[{ value: "a", label: "Approvals", count: 2 }, { value: "b", label: "Jobs to decide", count: 14 }, { value: "c", label: "Saved" }]} />
          </div>
        </Section>

        <Section title="StatStrip">
          <StatStrip label="Example" items={[{ value: 6, label: "new today" }, { value: 2, label: "waiting on you", to: "/inbox" }, { value: 11, label: "applied this week" }, { value: 1, label: "run live" }]} />
          <div className="dev-row"><Stat label="Median views" value="1.2K" /></div>
        </Section>

        <Section title="FeedRow">
          <div className="dev-feed">
            <DayLabel>Today</DayLabel>
            <FeedRow leading={<Briefcase aria-hidden="true" />} title="Backend engineer at Northwind" meta="Remote · 2d ago" time={new Date(Date.now() - 3_600_000).toISOString()} actions={<Button size="sm">Open</Button>} />
            <FeedRow tone="attention" leading={<StatusChip status="needs-you" label="" />} title="Workday needs a one-time code" actions={<Button size="sm" variant="primary">Enter code</Button>} />
            <FeedRow tone="info" leading={<StatusChip status="running" label="" />} title="Filling page 2 of 3" meta="Platform engineer · Contoso" />
            <FeedRow leading={<StatusChip status="failed" label="" />} title="Fabrikam application" error="The submit button was not found" />
            <FeedRow title="Selectable row" meta="Click or press Enter" selected onSelect={() => undefined} />
          </div>
        </Section>

        <Section title="DataTable">
          <DataTable label="Ready" columns={COLUMNS} rows={ROWS} rowKey={(row) => row.id} empty="Nothing" selectedKey={selected} onRowClick={(row) => { setSelected(row.id); setPanel(true); }} toolbar={<Chip tone="outline">3 jobs</Chip>} />
          <DataTable label="Loading" columns={COLUMNS} rows={undefined} rowKey={(row) => row.id} empty="Nothing" loading />
          <DataTable label="Error" columns={COLUMNS} rows={undefined} rowKey={(row) => row.id} empty="Nothing" error="Could not load jobs" onRetry={() => undefined} />
          <DataTable label="Empty" columns={COLUMNS} rows={[]} rowKey={(row) => row.id} empty="No jobs yet. Find some to get started." />
        </Section>

        <Section title="Skeleton and EmptyState">
          <Skeleton width={240} height={16} />
          <SkeletonList rows={2} height={40} />
          <EmptyState icon={Inbox} title="Nothing needs you right now." action={<Button size="sm">Do something</Button>}>One quiet sentence of explanation.</EmptyState>
        </Section>

        <Section title="Toast, Dialog, Sheet, ContextPanel">
          <div className="dev-row">
            <Button onClick={() => toast.show({ message: "Draft discarded", action: { label: "Undo", onClick: () => undefined }, choices: [{ label: "generic", onClick: () => undefined }, { label: "boring", onClick: () => undefined }] })}>Toast with action</Button>
            <Button onClick={() => toast.show({ message: "Could not reach the bridge", tone: "error" })}>Error toast</Button>
            <Button onClick={() => setDialog(true)} icon={ArrowRight}>Dialog</Button>
            <Button onClick={() => setSheet(true)}>Sheet</Button>
            <Button onClick={() => setPanel(true)}>Context panel</Button>
          </div>
        </Section>

        <Dialog open={dialog} onClose={() => setDialog(false)} title="Submit to Northwind?" description="This sends the application and cannot be undone." footer={<><Button autoFocus onClick={() => setDialog(false)}>Cancel</Button><Button variant="primary" onClick={() => setDialog(false)}>Submit application</Button></>} />
        <Sheet open={sheet} onClose={() => setSheet(false)} title="Sheet"><p className="quiet">Slides in from the side on desktop and from the bottom on a phone.</p></Sheet>
        <ContextPanel open={panel} title="Backend engineer" subtitle="Northwind" onClose={() => setPanel(false)}>
          <p className="quiet">Details for the selected row live here. It docks at 1280 px and wider and is a drawer below that.</p>
        </ContextPanel>
      </div>
    </div>
  );
}
