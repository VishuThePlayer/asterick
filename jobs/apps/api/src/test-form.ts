import type { Hono } from 'hono';

/**
 * A local, repeatable application form for benchmarking the agent (Groq vs local models).
 * Mirrors a typical ATS form. Every change is reported to /test/form-state so the
 * benchmark can score what the agent filled. Never submits anywhere.
 */
let lastState: Record<string, string> = {};

const FORM_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Test Application — Software Engineer at Benchmark Corp</title>
<style>body{font-family:system-ui;max-width:720px;margin:32px auto;padding:0 16px}label{display:block;margin:14px 0 4px;font-weight:600}input,select,textarea{width:100%;padding:8px;font:inherit}button{margin-top:20px;padding:10px 18px}</style></head>
<body><h1>Software Engineer — Benchmark Corp (Bengaluru)</h1><p>Apply for this job. <b>*</b> = required. Requirements: 1–3 years Node.js/TypeScript.</p>
<form id="application" onsubmit="event.preventDefault();document.getElementById('done').textContent='Submitted (test only, nothing sent)';">
<label for="first_name">First Name *</label><input id="first_name" name="first_name" required>
<label for="last_name">Last Name *</label><input id="last_name" name="last_name" required>
<label for="email">Email *</label><input id="email" name="email" type="email" required>
<label for="phone">Phone *</label><input id="phone" name="phone" type="tel" required>
<label for="linkedin">LinkedIn profile URL</label><input id="linkedin" name="linkedin">
<label for="country">Current country of residence *</label><select id="country" name="country" required><option value="">Select...</option><option>United States</option><option>India</option><option>Germany</option><option>Singapore</option></select>
<label for="authorized">Are you authorized to work in India? *</label><select id="authorized" name="authorized" required><option value="">Select...</option><option>Yes</option><option>No</option></select>
<label for="sponsorship">Will you require visa sponsorship? *</label><select id="sponsorship" name="sponsorship" required><option value="">Select...</option><option>Yes</option><option>No</option></select>
<label for="employed_before">Have you ever been employed by Benchmark Corp? *</label><select id="employed_before" name="employed_before" required><option value="">Select...</option><option>Yes</option><option>No</option></select>
<label for="notice">Notice period *</label><input id="notice" name="notice" required>
<label for="expected_ctc">Expected CTC (LPA) *</label><input id="expected_ctc" name="expected_ctc" required>
<label for="years">Years of professional experience *</label><input id="years" name="years" required>
<label for="why">Briefly describe a backend system you built. *</label><textarea id="why" name="why" rows="4" required></textarea>
<label for="resume">Resume *</label><input id="resume" name="resume" type="file" required>
<label><input id="consent" name="consent" type="checkbox"> I agree to the processing of my personal data *</label>
<button type="submit">Submit application</button><p id="done"></p></form>
<script>
const report=()=>{const s={};for(const el of document.querySelectorAll('#application input,#application select,#application textarea')){s[el.id]=el.type==='checkbox'?String(el.checked):el.type==='file'?(el.files&&el.files[0]?el.files[0].name:''):el.value;}
fetch('/test/form-state',{method:'POST',headers:{'content-type':'application/json','x-asterick':'1'},body:JSON.stringify(s)}).catch(()=>{});};
document.addEventListener('input',report);document.addEventListener('change',report);setInterval(report,1500);
</script></body></html>`;

export function mountTestForm(app: Hono<any>) {
  app.get('/test/form', context => context.html(FORM_HTML));
  app.post('/test/form-state', async context => { lastState = await context.req.json().catch(() => ({})) as Record<string, string>; return context.json({ ok: true }); });
  app.get('/test/form-state', context => context.json(lastState));
  app.delete('/test/form-state', context => { lastState = {}; return context.json({ ok: true }); });
}
