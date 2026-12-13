import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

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
  { title: "For replies", kind: "reply" },
  { title: "For quotes", kind: "quote" },
  { title: "For posts", kind: "original" },
  { title: "For every draft", kind: null },
];

const sentence = (clause: string) => clause.charAt(0).toUpperCase() + clause.slice(1).replace(/[.;]$/, "") + ".";

/** The voice profile as a paragraph written for him, in the reading face: each line of the model's becomes a sentence; the counts stay one press away. */
function VoiceProfile() {
  const overview = useQuery({ queryKey: ["learning-overview"], queryFn: api.learningOverview, refetchInterval: 60_000 });
  const voice = overview.data?.voice;
  if (!voice) return null;
  const lines = voice.text.split("\n").map((line) => line.trim()).filter(Boolean);
  const traits = lines.filter((line) => line.startsWith("- ")).map((line) => line.slice(2));
  const counts = lines.filter((line) => !line.startsWith("- ")).map((line) => line.replace(/^His /, "Your "));
  return (
    <section className="setup-part" aria-labelledby="setup-voice-profile">
      <h3 id="setup-voice-profile" className="x-sub-title">
        How you write
        <span className="x-sub-note">
          from {voice.built_from} posts, {relativeTime(voice.built_at)}
        </span>
      </h3>
      {traits.length > 0 && <p className="voice-portrait">{traits.map(sentence).join(" ")}</p>}
      {counts.length > 0 && (
        <details className="setup-fold">
          <summary>The counts behind it</summary>
          {counts.map((line) => (
            <p key={line} className="voice-counts">
              {line}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

/** A group of rules under one head: its name, how many are on, and the word "On" once, above the switches. */
function RuleGroup({ title, note, column, children }: { title: string; note?: string; column: string; children: ReactNode }) {
  return (
    <section className="rule-group" aria-label={title}>
      <div className="rule-group-head">
        <h4>
          {title}
          {note && <span>{note}</span>}
        </h4>
        <span aria-hidden="true">{column}</span>
      </div>
      {children}
    </section>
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
  const edit = (rule: Rule) => (next: { text?: string; status?: RuleStatus }) => change.mutateAsync(() => api.updateRule(rule.id, next));
  const remove = (rule: Rule) => () => change.mutate(() => api.deleteRule(rule.id));
  const row = (rule: Rule, candidate = false) => <RuleRow key={rule.id} rule={rule} candidate={candidate} onChange={edit(rule)} onDelete={remove(rule)} />;

  return (
    <>
      <LearningSync />
      <VoiceProfile />
      <ToneProfiles />

      <section className="setup-part" aria-labelledby="setup-rules">
        <div className="setup-part-head">
          <h3 id="setup-rules" className="x-sub-title">
            Rules <span className="x-sub-note">{settled.filter((rule) => rule.status === "active").length} on</span>
          </h3>
          <AddRule onAdded={() => void refresh()} />
        </div>
        <p className="setup-about">Your retry reasons, edits and choices become rules, and every writer reads the ones that are on. Press a rule's words to change them.</p>
        {change.error && (
          <p className="error" role="alert">
            {change.error.message}
          </p>
        )}
        {rules.isLoading && <SkeletonList rows={6} height={48} />}
        {rules.error && <p className="error">The rules could not load: {rules.error.message}</p>}
        {rules.data && all.length === 0 && <p className="quiet">No rules yet. Add one above, or retry a story with a reason.</p>}

        {noticed.length > 0 && (
          <RuleGroup title="Noticed, not used yet" note="Patterns seen in your decisions. Keep the ones that are true." column="">
            <ul className="rule-list">{noticed.map((rule) => row(rule, true))}</ul>
          </RuleGroup>
        )}

        {GROUPS.map(({ title, kind }) => {
          const group = settled.filter((rule) => (rule.scope_kind ?? null) === kind);
          const on = group.filter((rule) => rule.status === "active");
          const off = group.filter((rule) => rule.status !== "active");
          if (group.length === 0) return null;
          return (
            <RuleGroup key={title} title={title} note={`${on.length} on`} column="On">
              <ul className="rule-list">{on.map((rule) => row(rule))}</ul>
              {off.length > 0 && (
                <details className="setup-fold">
                  <summary>{off.length} turned off</summary>
                  <ul className="rule-list">{off.map((rule) => row(rule))}</ul>
                </details>
              )}
            </RuleGroup>
          );
        })}
      </section>

      <VoiceReview />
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
    <form className="setup-add rule-add" onSubmit={submit}>
      <Select aria-label="Rule list" value={file} onChange={(event) => setFile(event.target.value as RuleFile)}>
        <option value="style">Style</option>
        <option value="lessons">Lesson</option>
      </Select>
      <Input aria-label="A new rule" value={text} placeholder="Never open with a question" invalid={add.isError} onChange={(event) => setText(event.target.value)} />
      <Button type="submit" icon={Plus} loading={add.isPending} disabled={!text.trim()}>
        Add
      </Button>
      {add.error && (
        <p className="error" role="alert">
          {add.error.message}
        </p>
      )}
    </form>
  );
}
