import type { Pending } from "./hooks";

/** What a prompt needs, as a phrase after the run's title: "Apply: Backend Engineer @ Acme needs a one-time code". */
export function needsPhrase({ interaction }: Pending): string {
  switch (interaction.kind) {
    case "approval": return "is ready to submit";
    case "question": return "has a question";
    case "human": return "needs you in the browser tab";
    case "secret": return interaction.secretKind === "otp" ? "needs a one-time code" : "needs a login";
  }
}

/** The label of the one button that deals with a prompt. */
export function actionLabel({ interaction }: Pending): string {
  switch (interaction.kind) {
    case "approval": return "Review";
    case "question": return "Answer";
    case "human": return "Open";
    case "secret": return interaction.secretKind === "otp" ? "Enter code" : interaction.secretKind === "username" ? "Enter username" : "Enter password";
  }
}
