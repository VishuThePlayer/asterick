---
name: lever-apply
description: Apply on Lever (jobs.lever.co): one-page form at /apply
applies_to: jobs.lever.co
---
The job page (`jobs.lever.co/<company>/<id>`) has "APPLY FOR THIS JOB"; the form is one page at `.../<id>/apply`.

1. Resume: the control "ATTACH RESUME/CV" is handled by upload_resume. Lever then tries to parse the file and may prefill fields; "Couldn't auto-read resume" is harmless. Read the form again afterwards and check what was prefilled.
2. Required text fields: Full name, Email, Phone, Current company, LinkedIn URL. Fill them from the profile. Twitter, GitHub, Portfolio and Other website are optional; give the ones the profile has.
3. "Current location" is an autocomplete that rejects text not picked from its suggestions. Give the city (for example "Bengaluru"); the tools type it and pick a suggestion, and report which one. If that fails, try the city only, or ask_user.
4. Pronoun checkboxes are optional: leave them unless the profile says otherwise.
5. Custom questions are Yes/No radio groups and textareas. read_page shows each as `Question: "..."` with its options below. Answer from the profile. For CTC, notice period and similar, use the saved answers; ask_user when unknown.
6. An hCaptcha may appear on submit: call wait_for_human.
7. "SUBMIT APPLICATION" needs intent "submit". Success shows a confirmation page ("Application submitted!").

Pay questions: "current" CTC/salary takes the saved Current CTC; "expected" takes the saved Expected CTC. Never put one in place of the other, and never change a pay field that is already correct.
