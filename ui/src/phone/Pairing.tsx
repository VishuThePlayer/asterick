import { useState, type FormEvent } from "react";

import { api } from "../api";
import { Button } from "../ui/Button";
import { Input } from "../ui/Field";

/** The page a phone sees until it is paired: the code is shown on the laptop under Settings, Phone access. */
export function Pairing({ onPaired }: { onPaired: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await api.login(code.trim());
      onPaired();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not connect.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="pairing">
      <form className="pairing-card" onSubmit={(event) => void submit(event)}>
        <p className="brand"><span className="brand-mark" aria-hidden="true">*</span>Asterick</p>
        <h1 className="page-title">Enter the pairing code</h1>
        <p className="quiet">It is on your laptop under Settings, Phone access. This phone stays signed in for 30 days.</p>
        <Input
          className="pairing-code"
          autoFocus
          autoCapitalize="characters"
          autoComplete="one-time-code"
          spellCheck={false}
          maxLength={8}
          placeholder="8 characters"
          aria-label="Pairing code"
          value={code}
          onChange={(event) => setCode(event.target.value.toUpperCase())}
        />
        {error && <p className="error" role="alert">{error}</p>}
        <Button type="submit" variant="primary" size="lg" loading={busy} disabled={code.trim().length < 8}>Connect</Button>
      </form>
    </main>
  );
}
