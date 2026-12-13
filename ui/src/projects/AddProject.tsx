import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useId, useState } from "react";

import { api } from "../api";
import { ActionButton } from "../kit/arc/ActionButton";
import { Alert } from "../kit/arc/Alert";
import { Input } from "../ui/Field";

/** A project is a name and a line, with an optional public link and a folder that holds its git repository. */
export function AddProject() {
  const queryClient = useQueryClient();
  const uid = useId();
  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [link, setLink] = useState("");
  const [folder, setFolder] = useState("");
  const add = useMutation({
    mutationFn: () => api.addProject({ name, summary, link: link || undefined, repo_path: folder || undefined }),
    onSuccess: async () => {
      setName("");
      setSummary("");
      setLink("");
      setFolder("");
      await queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
  const read = add.data?.read;

  return (
    <form className="project-add" onSubmit={(event) => event.preventDefault()}>
      <h2 className="section-title">Add a project</h2>
      <div className="project-add-grid">
        <label className="project-field" htmlFor={`${uid}-name`}>
          <span>Public name</span>
          <Input id={`${uid}-name`} value={name} placeholder="As a post would say it" onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="project-field" htmlFor={`${uid}-link`}>
          <span>
            Public link <i>optional</i>
          </span>
          <Input id={`${uid}-link`} value={link} placeholder="https://" onChange={(event) => setLink(event.target.value)} />
        </label>
        <label className="project-field wide" htmlFor={`${uid}-line`}>
          <span>One line about it</span>
          <Input id={`${uid}-line`} value={summary} placeholder="In your words" maxLength={200} onChange={(event) => setSummary(event.target.value)} />
        </label>
        <label className="project-field wide" htmlFor={`${uid}-folder`}>
          <span>
            Folder of its git repository <i>optional</i>
          </span>
          <Input id={`${uid}-folder`} value={folder} placeholder="C:\coding\app" onChange={(event) => setFolder(event.target.value)} />
        </label>
      </div>
      <div className="project-add-actions">
        {/* Enter in any field presses this button. */}
        <ActionButton type="submit" variant="primary" icon={Plus} label="Add project" pendingLabel="Adding" successLabel="Added" onAction={() => add.mutateAsync()} onActionError={() => undefined} disabled={!name.trim() && !add.isPending} />
        {read && (
          <span className="project-facts" role="status">
            Read {read.new} {read.new === 1 ? "commit" : "commits"}
            {read.dropped > 0 && `, left out ${read.dropped}`}
          </span>
        )}
      </div>
      <Alert tone="danger" open={Boolean(add.error)} title={add.error?.message ?? ""} />
    </form>
  );
}
