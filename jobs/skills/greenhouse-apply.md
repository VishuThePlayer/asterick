---
name: greenhouse-apply
description: Apply on Greenhouse boards (boards.greenhouse.io / job-boards.greenhouse.io) — single-page form, no login
applies_to: greenhouse.io
---
1. Single page form: first/last name, email, phone, resume, LinkedIn, custom questions, EEO section.
2. PHONE: type as +91XXXXXXXXXX. A bare 10-digit number becomes "082098…" and submit fails with "error processing your application".
3. Resume: upload_resume on the "Attach" file input (input[type=file], usually id "resume"). Do not use the "Enter manually" textarea.
4. Location field is an autocomplete: type "Bengaluru", wait 1 s, pick the "Bengaluru, Karnataka, India" option.
5. Custom selects (React-Select): click, type the option, press Enter; verify with read_page.
6. Before submit: read_page and verify every required (*) field is set.
7. Submit button: "Submit application" (intent "submit"). Success page says "Thank you for applying".

Pay questions: "current" CTC/salary takes the saved Current CTC; "expected" takes the saved Expected CTC. Never put one in place of the other, and never change a pay field that is already correct.
