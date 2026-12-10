import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { api, type Rule, type RuleFile, type RuleStatus } from "../api";
import { ScrollPage } from "../components/ScrollPage";
import { RuleRow } from "./RuleRow";

const FILES: { file: RuleFile; title: string; intro: string }[] = [
  { file: "style", title: "Style", intro: "How your posts should sound." },
  { file: "lessons", title: "Lessons", intro: "What worked and what did not." },
];

/** What the manager has learned about your voice and results. Edit, switch off or add rules. */
export function Learned() {
  const queryClient = useQueryClient();
  const rules = useQuery({ queryKey: ["rules"], queryFn: api.rules });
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
      {FILES.map(({ file, title, intro }) => (
        <section key={file} className="learned-section">
          <h2>{title}</h2>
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
          <h2>Noticed</h2>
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
      <h2>Add a rule</h2>
      <div className="add-rule-row">
        <select aria-label="Rule list" value={file} onChange={(event) => setFile(event.target.value as RuleFile)}>
          <option value="style">Style</option>
          <option value="lessons">Lessons</option>
        </select>
        <input type="text" aria-label="Rule" value={text} placeholder="Never open with a question" onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="primary-btn" disabled={add.isPending || !text.trim()}>
          Add
        </button>
      </div>
      {add.error && <p className="error">{add.error.message}</p>}
    </form>
  );
}
