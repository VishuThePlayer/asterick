/*
 * Arc (uiarc.dev) File Dropzone. MIT, (c) 2026 Elia Kuratli.
 * Kept: the drag state machine (a depth counter so moving over children does not flicker, only drags that carry
 * files count, `dropEffect = "copy"`), the `accept` matching by extension, wildcard or exact type, the refusal said
 * in words with a short decaying shake, the label that swaps to "Drop to …" while a file is over the target, the
 * keyboard path (a real button opens the hidden file input) and the polite live region.
 * Changed: no big empty box, no file list, no upload progress. It is one row (the caller's content, then the button
 * at its end) that is also the drop target: on drag-over it gets a dashed `--text-3` outline and the drop words.
 * One file at a time; the caller uploads it.
 */
import { motion, useAnimationControls, useReducedMotion } from "motion/react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";

import { Button } from "../../ui/Button";

const SHAKE = { x: [0, -7, 6, -4, 3, -1.5, 0] };

function accepts(file: File, accept: string | undefined): boolean {
  const accepted = accept?.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean) ?? [];
  return accepted.length === 0 || accepted.some((type) => (type.startsWith(".") ? file.name.toLowerCase().endsWith(type) : type.endsWith("/*") ? file.type.startsWith(type.slice(0, -1)) : file.type === type));
}

type Props = {
  accept?: string;
  onFile: (file: File) => void;
  /** The button at the row's end: "Replace", "Upload resume". */
  action: string;
  /** While a file is over the row. */
  dropLabel?: string;
  busy?: boolean;
  busyLabel?: string;
  /** The row's content: the file mark, its name, when it was read. */
  children: ReactNode;
  className?: string;
};

export function FileDropzone({ accept, onFile, action, dropLabel = "Drop to replace", busy = false, busyLabel, children, className }: Props) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");
  const depth = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const shake = useAnimationControls();
  const reduced = useReducedMotion() ?? false;
  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

  const take = (files: FileList | null) => {
    const file = files?.[0];
    if (!file || busy) return;
    if (!accepts(file, accept)) {
      setError(`${file.name} is not an accepted file type${accept ? ` (${accept})` : ""}.`);
      if (!reduced) void shake.start(SHAKE, { duration: 0.42, ease: "easeOut" });
      return;
    }
    setError("");
    setSaid(`${file.name} added.`);
    onFile(file);
  };

  return (
    <div className={className}>
      <motion.div
        className="file-drop"
        data-dragging={dragging || undefined}
        animate={shake}
        onDragEnter={(event) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          depth.current += 1;
          setDragging(true);
        }}
        onDragOver={(event) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={(event) => {
          if (!carriesFiles(event)) return;
          depth.current = Math.max(0, depth.current - 1);
          if (!depth.current) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          depth.current = 0;
          setDragging(false);
          take(event.dataTransfer.files);
        }}
      >
        {dragging ? <span className="file-drop-words">{dropLabel}</span> : children}
        <Button size="sm" loading={busy} disabled={busy} onClick={() => input.current?.click()}>
          {busy && busyLabel ? busyLabel : action}
        </Button>
        <input
          ref={input}
          className="sr-only"
          type="file"
          accept={accept}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            take(event.target.files);
            event.target.value = "";
          }}
        />
      </motion.div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {said}
      </span>
    </div>
  );
}
