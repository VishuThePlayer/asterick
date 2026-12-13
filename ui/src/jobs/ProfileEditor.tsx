import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactElement, type ReactNode } from "react";

import { FormField } from "../kit/affect/FormField";
import { Accordion } from "../kit/arc/Accordion";
import { ActionButton } from "../kit/arc/ActionButton";
import { InlineEdit } from "../kit/arc/InlineEdit";
import { Input, Textarea } from "../ui/Field";
import { useToast } from "../ui/Toast";
import { jobsApi, type Profile } from "./api";

/** Standard application questions the agent answers from here and never guesses. */
const ANSWER_KEYS = [
  "Current CTC", "Expected CTC", "Notice period", "Work authorization (India)", "Needs visa sponsorship",
  "Willing to relocate", "Preferred work mode", "Gender (EEO)", "Disability (EEO)", "Veteran status (EEO)",
  "How did you hear about us", "Address line 1", "City", "State", "PIN code",
];

const TEXT_FIELDS = [
  ["fullName", "Full name", undefined],
  ["email", "Email", undefined],
  ["phone", "Phone", undefined],
  ["location", "Location", "Where you are, as forms ask for it"],
  ["headline", "Headline", "One line, as on a profile"],
] as const;
const LIST_FIELDS = [
  ["skills", "Skills", "Comma separated; used to score how well a job fits"],
  ["targetRoles", "Target roles", "Comma separated"],
  ["links", "Links", "Comma separated: portfolio, GitHub, LinkedIn"],
] as const;
type ListKey = (typeof LIST_FIELDS)[number][0];

const split = (text: string) => text.split(",").map((item) => item.trim()).filter(Boolean);
const lists = (profile: Profile): Record<ListKey, string> => ({ skills: profile.skills.join(", "), targetRoles: profile.targetRoles.join(", "), links: profile.links.join(", ") });

/** A settings row as in Setup's limits: the label (and its hint under it) on the left, the field on the right. */
function Row({ label, hint, id, children }: { label: string; hint?: string; id: string; children: ReactNode }) {
  return (
    <FormField layout="row" className="profile-row" label={label} hint={hint} htmlFor={id}>
      {children as ReactElement}
    </FormField>
  );
}

/** The details and saved answers the agent applies with, saved together by the one Save at the foot. */
export function ProfileEditor({ profile }: { profile: Profile }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(profile);
  // The comma lists are kept as typed, so a comma or a space can be typed; they are split when saved.
  const [typed, setTyped] = useState(() => lists(profile));
  const set = <K extends keyof Profile>(key: K, value: Profile[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const answerKeys = [...ANSWER_KEYS, ...Object.keys(draft.answers).filter((key) => !ANSWER_KEYS.includes(key))];
  // A list is re-split only when it was typed in, so a list that was not touched is saved as it came.
  const before = lists(profile);
  const listOf = (key: ListKey) => (typed[key] === before[key] ? draft[key] : split(typed[key]));
  const full: Profile = { ...draft, skills: listOf("skills"), targetRoles: listOf("targetRoles"), links: listOf("links") };
  const changed = JSON.stringify(draft) !== JSON.stringify(profile) || LIST_FIELDS.some(([key]) => typed[key] !== before[key]);

  const save = useMutation({
    mutationFn: () => jobsApi.saveProfile(full),
    onSuccess: () => {
      toast.show({ message: "Profile saved." });
      return queryClient.invalidateQueries({ queryKey: ["job-engine", "profile"] });
    },
    onError: (error) => toast.show({ message: `Profile not saved: ${error.message}`, tone: "error" }),
  });

  return (
    <form
      className="profile-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (changed && !save.isPending) save.mutate();
      }}
    >
      <section id="profile-details" className="profile-section">
        <h2 className="section-title">Details</h2>
        <p className="quiet">Used to fill forms and to score how well a job fits.</p>
        <div className="profile-rows">
          {TEXT_FIELDS.map(([key, label, hint]) => (
            <Row key={key} id={`profile-${key}`} label={label} hint={hint}>
              {key === "headline" ? (
                // A headline runs longer than the field: it wraps instead of hiding its end.
                <Textarea id={`profile-${key}`} className="profile-grow" rows={1} value={draft[key]} onChange={(event) => set(key, event.target.value)} />
              ) : (
                <Input id={`profile-${key}`} value={draft[key]} onChange={(event) => set(key, event.target.value)} />
              )}
            </Row>
          ))}
          <Row id="profile-years" label="Years of experience">
            <Input id="profile-years" type="number" step="0.1" min="0" value={draft.yearsExperience} onChange={(event) => set("yearsExperience", Number(event.target.value))} />
          </Row>
          {LIST_FIELDS.map(([key, label, hint]) => (
            <Row key={key} id={`profile-${key}`} label={label} hint={hint}>
              {/* A long list wraps in a box that grows with it, so every skill can be read. */}
              <Textarea id={`profile-${key}`} className="profile-grow" rows={1} value={typed[key]} onChange={(event) => setTyped((all) => ({ ...all, [key]: event.target.value }))} />
            </Row>
          ))}
          <Row id="profile-summary" label="Summary" hint="A few lines the agent can quote">
            <Textarea id="profile-summary" className="profile-grow" rows={3} value={draft.summary} onChange={(event) => set("summary", event.target.value)} />
          </Row>
        </div>
      </section>

      <section id="profile-saved-answers" className="profile-section">
        <h2 className="section-title">Saved answers</h2>
        <p className="quiet">The agent copies these into forms. When a question is not here it asks you. Open a question to change its answer.</p>
        <Accordion
          className="profile-answers"
          label="Saved answers"
          items={answerKeys.map((key) => ({
            id: key,
            title: key,
            meta: <span className="truncate">{draft.answers[key] || "–"}</span>,
            content: (
              <InlineEdit
                as="p"
                className="profile-answer"
                label={key}
                value={draft.answers[key] ?? ""}
                placeholder="No answer yet: the agent will ask you"
                onSave={(next) => set("answers", { ...draft.answers, [key]: next.trim() })}
              />
            ),
          }))}
        />
      </section>

      <div className="profile-foot" data-changed={changed || undefined}>
        {changed && <span className="quiet">Unsaved changes</span>}
        <ActionButton type="button" variant="primary" label="Save" pendingLabel="Saving" successLabel="Saved" disabled={!changed} onAction={() => save.mutateAsync()} onActionError={() => undefined} />
      </div>
    </form>
  );
}
