import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { api, type Rule, type RuleFile, type RuleStatus } from "../../api";
import { LearningSync } from "../../components/LearningSync";
import { relativeTime } from "../../format";
import { Button } from "../../ui/Button";
import { Input, Select } from "../../ui/Field";
import { SkeletonList } from "../../ui/Skeleton";
import { useRules } from "../hooks";
import { RuleRow } from "../RuleRow";
import { ToneProfiles, VoiceReview } from "../VoiceCorpus";

const GROUPS: { title: string; kind: string | null }[] = [
  { title: "Replies", kind: "reply" },
  { title: "Quotes", kind: "quote" },
  { title: "Posts", kind: "original" },
  { title: "Every draft", kind: null },
];

/** The voice profile as one paragraph: the model's lines become clauses; the counts stay below in small type. */
function VoiceProfile() {
  const overview = useQuery({ queryKey: ["learning-overview"], queryFn: api.learningOverview, refetchInterval: 60_000 });
  const voice = overview.data?.voice;
  if (!voice) return null;
  const lines = voice.text.split("\n").map((line) => line.trim()).filter(Boolean);
  const traits = lines.filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  const counts = lines.filter((line) => !line.startsWith("- ")).map((line) => line.replace(/^His /, "Your "));
  return (
    <div className="voice">
      {traits.length > 0 && <p>Your writing {traits.join("; ")}.</p>}
      <details>
        <summary>
          Built from {voice.built_from} posts, {relativeTime(voice.built_at)}: the counts
        </summary>
        {counts.map((line) => (
          <p key={line} className="mono muted">
            {line}
          </p>
        ))}
      </details>
    </div>
  );
}

/** What the writers are told: the rules, with Add a rule and Sync now; then the lines of his own they learn his voice from. */
export function VoiceRulesSection() {
  const queryClient = useQueryClient();
  const rules = useRules();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["rules"] });
  const change = useMutation({ mutationFn: (action: () => Promise<unknown>) => action(), onSuccess: refresh });

  const all = rules.data ?? [];
  const noticed = all.filter((rule) => rule.status === "candidate");
  const settled = all.filter((rule) => rule.status !== "candidate");
  const edit = (rule: Rule) => (next: { text?: string; status?: RuleStatus }) => change.mutate(() => api.updateRule(rule.id, next));
  const remove = (rule: Rule) => () => change.mutate(() => api.deleteRule(rule.id));

  return (
    <>
      <LearningSync />
      <VoiceProfile />
      <ToneProfiles />
      {change.error && <p className="error">{change.error.message}</p>}

      <div className="x-sub">
        <h3 className="x-sub-title">
          Rules <span className="mono">{settled.filter((rule) => rule.status === "active").length} on</span>
        </h3>
        <p className="quiet">Your retry reasons, edits and choices become rules, and every writer reads the ones that are on. Click a rule to change its words.</p>
        {rules.isLoading && <SkeletonList />}
        {rules.data && all.length === 0 && <p className="quiet">No rules yet. Add one below, or retry a story with a reason.</p>}

        {noticed.length > 0 && (
          <section className="learned-section">
            <h4 className="rule-group-title">Noticed, not used yet</h4>
            <p className="quiet">Patterns seen in your decisions. Keep the ones that are true.</p>
            <ul className="rule-list">
              {noticed.map((rule) => (
                <RuleRow key={rule.id} rule={rule} candidate onChange={edit(rule)} onDelete={remove(rule)} />
              ))}
            </ul>
          </section>
        )}

        {GROUPS.map(({ title, kind }) => {
          const group = settled.filter((rule) => (rule.scope_kind ?? null) === kind);
          const on = group.filter((rule) => rule.status === "active");
          const off = group.filter((rule) => rule.status !== "active");
          if (group.length === 0) return null;
          return (
            <section key={title} className="learned-section">
              <h4 className="rule-group-title">
                {kind === null ? "For every draft" : `For ${title.toLowerCase()}`} <span className="mono">{on.length} on</span>
              </h4>
              <ul className="rule-list">
                {on.map((rule) => (
                  <RuleRow key={rule.id} rule={rule} onChange={edit(rule)} onDelete={remove(rule)} />
                ))}
              </ul>
              {off.length > 0 && (
                <details className="rules-off">
                  <summary>{off.length} turned off</summary>
                  <ul className="rule-list">
                    {off.map((rule) => (
                      <RuleRow key={rule.id} rule={rule} onChange={edit(rule)} onDelete={remove(rule)} />
                    ))}
                  </ul>
                </details>
              )}
            </section>
          );
        })}
        <AddRule onAdded={() => void refresh()} />
      </div>

      <div className="x-sub">
        <VoiceReview />
      </div>
    </>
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
      <h4 className="rule-group-title">Add a rule</h4>
      <div className="add-rule-row">
        <Select aria-label="Rule list" value={file} onChange={(event) => setFile(event.target.value as RuleFile)}>
          <option value="style">Style</option>
          <option value="lessons">Lesson</option>
        </Select>
        <Input aria-label="Rule" value={text} placeholder="Never open with a question" onChange={(event) => setText(event.target.value)} />
        <Button type="submit" loading={add.isPending} disabled={!text.trim()}>
          Add
        </Button>
      </div>
      {add.error && <p className="error">{add.error.message}</p>}
    </form>
  );
}
