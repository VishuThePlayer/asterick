---
name: workday-apply
description: Apply on Workday (*.myworkdayjobs.com) — account sign-in, multi-step wizard, data-automation-id fields
applies_to: myworkdayjobs.com
---
0. Workday pages are a slow single-page app: if read_page shows only the header (Sign In / Search for Jobs), call wait 3 then read_page again. NEVER scroll to look for the form: the "Apply" button is `a[button]{adventureButton}` near the top.
1. On the job page, click "Apply" (intent "open"), then "Apply Manually" (or "Use My Last Application" if offered and the data is current).
2. Sign-in page: each tenant has its own account. Use fill_credential for email (kind username) and password. If no account exists, the user must create one — call wait_for_human ("Create your Workday account for <tenant>, then click Done"). A verification email may be needed.
3. Fields have stable `data-automation-id` attributes (e.g. `legalNameSection_firstName`, `addressSection_city`, `phone-number`). read_page shows them in the label.
4. Dropdowns are custom buttons: click the button, then find the option text and click it. Verify with read_page.
5. "How did you hear about us": pick "LinkedIn" or "Company Website" truthfully.
6. Pre-filled data: CHECK address and phone — old saved values are common. Overwrite with the profile.
7. Resume: upload_resume on the file input in "My Experience"; Workday parses it into work history — review parsed entries, delete duplicates.
8. Voluntary disclosures / self-identify: use the profile ANSWERS; never guess.
9. Review page: read_page, confirm every section, then click "Submit" with intent "submit".
10. Success shows "Application Submitted" / a confirmation banner — get_page_text and report it.

Pay questions: "current" CTC/salary takes the saved Current CTC; "expected" takes the saved Expected CTC. Never put one in place of the other, and never change a pay field that is already correct.
