import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { api, type Rule, type RuleFile, type RuleStatus } from "../api";
import { LearningSync } from "../components/LearningSync";
import { ScrollPage } from "../components/ScrollPage";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Field";
import { SkeletonList } from "../ui/Skeleton";
import { useRules } from "./hooks";
import { LearnerPanel } from "./LearnerPanel";
import { RuleRow } from "./RuleRow";

/** How long a changed rule keeps its highlight; the fade itself takes 240 ms. */
const FRESH_MS = 1500;

const FILES: { file: RuleFile; title: string; intro: string }[] = [
  { file: "style", title: "Style", intro: "How your posts should sound." },
  { file: "lessons", title: "Lessons", intro: "What worked and what did not." },
];

/** What the manager has learned about your voice and results. Edit, switch off or add rules. */
export function Learned() {
  const queryClient = useQueryClient();
  const rules = useRules();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["rules"] });
  const update = useMutation({
    mutationFn: ({ id, ...change }: { id: number; text?: string; status?: RuleStatus }) => api.updateRule(id, change),
    onSuccess: refresh,
  });

  const all = rules.data ?? [];
  const fresh = useFreshRules(rules.data);
  const noticed = all.filter((rule) => rule.status === "candidate");
  const listFor = (file: RuleFile) => all.filter((rule) => rule.file === file && rule.status !== "candidate");
  const edit = (rule: Rule, change: { text?: string; status?: RuleStatus }) => update.mutate({ id: rule.id, ...change });

  return (
    <ScrollPage>
      <LearningSync />
      {update.error && <p className="error">{update.error.message}</p>}
      {rules.isLoading && <SkeletonList />}
      {!rules.isLoading && FILES.map(({ file, title, intro }) => (
        <section key={file} className="learned-section">
          <h2 className="section-title">{title}</h2>
          <p className="quiet">{intro}</p>
          <ul className="rule-list">
            {listFor(file).map((rule) => (
              <RuleRow key={rule.id} rule={rule} fresh={fresh.has(rule.id)} onChange={(change) => edit(rule, change)} />
            ))}
          </ul>
          {rules.data && listFor(file).length === 0 && <p className="quiet">Nothing here yet.</p>}
        </section>
      ))}

      {noticed.length > 0 && (
        <section className="learned-section">
          <h2 className="section-title">Noticed</h2>
          <p className="quiet">Patterns it saw but has not acted on. Keep the ones that are true.</p>
          <ul className="rule-list">
            {noticed.map((rule) => (
              <RuleRow key={rule.id} rule={rule} candidate fresh={fresh.has(rule.id)} onChange={(change) => edit(rule, change)} />
            ))}
          </ul>
        </section>
      )}

      <LearnerPanel />

      <AddRule onAdded={refresh} />
    </ScrollPage>
  );
}

/** Rules that appeared or changed since the list last loaded, for a moment, so a learning run's work is easy to spot. */
function useFreshRules(rules: Rule[] | undefined): Set<number> {
  const known = useRef<Map<number, string> | null>(null);
  const [fresh, setFresh] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!rules) return;
    const before = known.current;
    known.current = new Map(rules.map((rule) => [rule.id, rule.updated_at]));
    if (!before) return;
    const changed = rules.filter((rule) => before.get(rule.id) !== rule.updated_at).map((rule) => rule.id);
    if (changed.length === 0) return;
    setFresh(new Set(changed));
    const timer = window.setTimeout(() => setFresh(new Set()), FRESH_MS);
    return () => window.clearTimeout(timer);
  }, [rules]);

  return fresh;
}

function AddRule({ onAdded }: { onAdded: () => void }) {
  const [file, setFile] = useState<RuleFile>("style");
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: () => api.addRule(file, text.trim()),
    onSuccess: () => {
      setText("");
      onAdded();
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) add.mutate();
  };

  return (
    <form className="add-rule" onSubmit={submit}>
      <h2 className="section-title">Add a rule</h2>
      <div className="add-rule-row">
        <Select aria-label="Rule list" value={file} onChange={(event) => setFile(event.target.value as RuleFile)}>
          <option value="style">Style</option>
          <option value="lessons">Lessons</option>
        </Select>
        <Input aria-label="Rule" value={text} placeholder="Never open with a question" onChange={(event) => setText(event.target.value)} />
        <Button type="submit" variant="primary" loading={add.isPending} disabled={!text.trim()}>
          Add
        </Button>
      </div>
      {add.error && <p className="error">{add.error.message}</p>}
    </form>
  );
}
