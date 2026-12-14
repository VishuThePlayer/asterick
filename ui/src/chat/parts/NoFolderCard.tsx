import { FolderOpen } from "lucide-react";

import { PICK_FOLDER } from "./notices";

/** "No working folder is set" with a button that opens the folder chip. It never picks one itself. */
export function NoFolderCard() {
  return (
    <div className="no-folder" role="note">
      <span>No working folder is set, so nothing can be made or run on your PC yet.</span>
      <button type="button" className="no-folder-pick" onClick={() => window.dispatchEvent(new CustomEvent(PICK_FOLDER))}>
        <FolderOpen aria-hidden />
        Pick a folder
      </button>
    </div>
  );
}
