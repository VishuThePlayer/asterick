import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";

import { api } from "../api";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";

/** A project is a name and a line, with an optional public link and a folder that holds its git repository. */
export function AddProject() {
  const queryClient = useQueryClient();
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

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) add.mutate();
  };

  return (
    <form className="project-add" onSubmit={submit}>
      <h2 className="section-title">Add a project</h2>
      <Input value={name} aria-label="Public name" placeholder="Public name, as a post would say it" onChange={(event) => setName(event.target.value)} />
      <Input value={summary} aria-label="One line" placeholder="One line about it, in your words" maxLength={200} onChange={(event) => setSummary(event.target.value)} />
      <Input value={link} aria-label="Public link" placeholder="Public link (optional)" onChange={(event) => setLink(event.target.value)} />
      <Input value={folder} aria-label="Folder" placeholder="Folder of its git repository (optional), for example C:\coding\app" onChange={(event) => setFolder(event.target.value)} />
      <div className="project-add-actions">
        <Button type="submit" icon={Plus} loading={add.isPending} disabled={!name.trim()}>
          Add
        </Button>
        {add.data?.read && (
          <span className="mono">
            Read {add.data.read.new} commits{add.data.read.dropped > 0 && `, left out ${add.data.read.dropped}`}
          </span>
        )}
      </div>
      {add.error && <p className="error">{add.error.message}</p>}
    </form>
  );
}
