import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { api, type Rule, type RuleFile, type RuleStatus } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Field";
import { SkeletonList } from "../ui/Skeleton";
import { useRules } from "./hooks";
import { RuleRow } from "./RuleRow";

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
  const noticed = all.filter((rule) => rule.status === "candidate");
  const listFor = (file: RuleFile) => all.filter((rule) => rule.file === file && rule.status !== "candidate");
  const edit = (rule: Rule, change: { text?: string; status?: RuleStatus }) => update.mutate({ id: rule.id, ...change });

  return (
    <ScrollPage>
      {update.error && <p className="error">{update.error.message}</p>}
      {rules.isLoading && <SkeletonList />}
      {!rules.isLoading && FILES.map(({ file, title, intro }) => (
        <section key={file} className="learned-section">
          <h2 className="section-title">{title}</h2>
          <p className="quiet">{intro}</p>
          <ul className="rule-list">
            {listFor(file).map((rule) => (
              <RuleRow key={rule.id} rule={rule} onChange={(change) => edit(rule, change)} />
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
              <RuleRow key={rule.id} rule={rule} candidate onChange={(change) => edit(rule, change)} />
            ))}
          </ul>
        </section>
      )}

      <AddRule onAdded={refresh} />
    </ScrollPage>
  );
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
