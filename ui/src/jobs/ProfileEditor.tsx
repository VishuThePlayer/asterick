import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "../ui/Button";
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
  ["fullName", "Full name"],
  ["email", "Email"],
  ["phone", "Phone"],
  ["location", "Location"],
  ["headline", "Headline"],
] as const;

const split = (text: string) => text.split(",").map((item) => item.trim()).filter(Boolean);

/** The details and saved answers the agent applies with, saved together. */
export function ProfileEditor({ profile }: { profile: Profile }) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(profile);
  const set = <K extends keyof Profile>(key: K, value: Profile[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const answerKeys = [...ANSWER_KEYS, ...Object.keys(draft.answers).filter((key) => !ANSWER_KEYS.includes(key))];

  const save = useMutation({
    mutationFn: () => jobsApi.saveProfile(draft),
    onSuccess: () => {
      toast.show({ message: "Profile saved." });
      return queryClient.invalidateQueries({ queryKey: ["job-engine", "profile"] });
    },
    onError: (error) => toast.show({ message: `Profile not saved: ${error.message}`, tone: "error" }),
  });

  return (
    <form className="profile-form" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <section id="profile-details" className="profile-section">
        <h2 className="section-title">Details</h2>
        <p className="quiet">Used to fill forms and to score how well a job fits.</p>
        <div className="form-grid">
          {TEXT_FIELDS.map(([key, label]) => (
            <label key={key} className="form-field">{label}<Input value={draft[key]} onChange={(event) => set(key, event.target.value)} /></label>
          ))}
          <label className="form-field">Years of experience<Input type="number" step="0.1" min="0" value={draft.yearsExperience} onChange={(event) => set("yearsExperience", Number(event.target.value))} /></label>
          <label className="form-field wide">Skills, comma separated<Input value={draft.skills.join(", ")} onChange={(event) => set("skills", split(event.target.value))} /></label>
          <label className="form-field wide">Target roles, comma separated<Input value={draft.targetRoles.join(", ")} onChange={(event) => set("targetRoles", split(event.target.value))} /></label>
          <label className="form-field wide">Links, comma separated<Input value={draft.links.join(", ")} onChange={(event) => set("links", split(event.target.value))} /></label>
          <label className="form-field wide">Summary<Textarea rows={3} value={draft.summary} onChange={(event) => set("summary", event.target.value)} /></label>
        </div>
      </section>

      <section id="profile-saved-answers" className="profile-section">
        <h2 className="section-title">Saved answers</h2>
        <p className="quiet">The agent copies these into forms. When a question is not here it asks you.</p>
        <div className="form-grid">
          {answerKeys.map((key) => (
            <label key={key} className="form-field">{key}<Input value={draft.answers[key] ?? ""} onChange={(event) => set("answers", { ...draft.answers, [key]: event.target.value })} /></label>
          ))}
        </div>
      </section>

      <div className="form-actions">
        <Button type="submit" variant="primary" loading={save.isPending}>Save profile</Button>
      </div>
    </form>
  );
}
