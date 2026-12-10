---
name: ashby-apply
description: Apply on Ashby (jobs.ashbyhq.com) — Application tab form, autofill-from-resume quirks
applies_to: jobs.ashbyhq.com
---
1. Open the "Application" tab on the job page.
2. Optional "Autofill from resume": upload_resume there first, wait 3 s, then CHECK every field — autofill/typing can prepend a stray character (e.g. "aVitthal"). Fix with form_input.
3. Yes/No questions are buttons, not radios: click the button with the right text.
4. Read back all values (read_page) immediately before clicking "Submit Application" (intent "submit").
5. Success: "Thanks for applying" / "Application submitted".

Pay questions: "current" CTC/salary takes the saved Current CTC; "expected" takes the saved Expected CTC. Never put one in place of the other, and never change a pay field that is already correct.
