---
name: linkedin-easy-apply
description: Apply to a LinkedIn job with Easy Apply in the user's signed-in browser, one step at a time, stopping for approval before Submit
applies_to: linkedin.com
---
The user is signed in to LinkedIn in this browser. Clicks and read_page already wait for loading.

1. On the job page (`linkedin.com/jobs/view/<id>`) find the apply button. Its label is "Easy Apply to this job".
   - Easy Apply: click it (intent "open"). A dialog opens and read_page then lists only the dialog.
   - "Apply on company website" (or "Apply" with an external-link icon): it opens the company site in a NEW tab, which becomes your current tab automatically. The click result says so. Just read_page and follow that site's skill. Never look for the job through the company homepage; use the tab the click opened.
   - "Applied" or "No longer accepting applications": stop and report it.
   - Sign-in or security-check page: wait_for_human.
2. Steps, in order: contact, resume, additional questions (sometimes several pages), review. Footer buttons: "Back", "Next", then "Review", then "Submit application".
   - Contact: email and phone country code are pre-filled selects, plus a tel input. Leave them unless empty or wrong.
   - Resume: the selected file shows as a `div[button]` "PDF <name> <date>" next to an "Upload resume" button. Keep the selected file and click Next. Do not click "Upload resume" (use upload_resume only if no file is selected).
   - Questions: inputs are often pre-filled from earlier applications. Check every one against the profile and correct wrong ones.
     - Years with a named skill: the true number from the profile, 0 if the skill is not there. Whole numbers only.
     - Yes/No, dropdown, radio: pick an existing option with select_option or click.
     - Anything the profile cannot answer (salary, "why this company"): ask_user with numbered options. Never guess.
   - A red error after "Next" means that answer was rejected: read it, fix that field, try again.
   - If a ref is reported gone, the page re-rendered: read_page again.
3. Review: read_page once and check every answer. Untick "Follow <company>" unless the user asked to follow.
   Then click "Submit application" with intent "submit". The user approves or declines.
4. After submit a confirmation dialog appears: click "Done". Report `status: submitted`.
5. To give up part-way: click the dialog's X, then "Discard" (or "Save" for a draft). Report why.

Limits and safety:
- Do not open other people's profiles or send messages or connection requests here (see linkedin-referral).
- CAPTCHA, "unusual activity" or an identity check: stop, wait_for_human, do not retry on your own.
- If the same step fails twice, ask_user what to do instead of clicking around.

Pay questions: "current" CTC/salary takes the saved Current CTC; "expected" takes the saved Expected CTC. Never put one in place of the other, and never change a pay field that is already correct.
