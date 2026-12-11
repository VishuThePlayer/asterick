import type { Hono } from 'hono';

/**
 * A local practice page shaped like a LinkedIn "Easy Apply" flow: a job page with an Easy Apply
 * button that opens a modal dialog with several steps (contact, resume, questions, review).
 * It lets the agent be tested on that pattern without touching LinkedIn. Nothing is sent anywhere;
 * the page only reports what was filled to /test/easy-apply-state.
 */
let lastState: Record<string, string> = {};

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Backend Engineer | Practice Corp | Practice Jobs</title>
<style>
body{font-family:system-ui;margin:0;background:#f3f2ef}main{max-width:760px;margin:24px auto;background:#fff;padding:24px;border:1px solid #ddd}
nav a{margin-right:14px}button{padding:8px 16px;font:inherit}label{display:block;margin:12px 0 4px;font-weight:600}
input,select,textarea{width:100%;padding:8px;font:inherit;box-sizing:border-box}
.backdrop{position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;align-items:center;justify-content:center}
.backdrop.open{display:flex}.modal{background:#fff;width:560px;max-height:86vh;overflow:auto;padding:20px;border-radius:8px}
.artdeco-loader{width:36px;height:36px;margin:24px auto;border:4px solid #ddd;border-top-color:#0a66c2;border-radius:50%;animation:spin 1s linear infinite;display:none}@keyframes spin{to{transform:rotate(360deg)}}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}.file-row{padding:8px;border:1px solid #ccc;border-radius:4px;margin:8px 0}[role=button].upload{display:inline-block;padding:8px 16px;border:1px solid #0a66c2;border-radius:4px;color:#0a66c2;cursor:pointer}
.step{display:none}.step.on{display:block}.row{display:flex;gap:8px;justify-content:flex-end;margin-top:18px}.error{color:#b00020;font-size:13px}
</style></head><body>
<nav style="padding:10px 24px;background:#fff;border-bottom:1px solid #ddd"><a href="#">Home</a><a href="#">My Network</a><a href="#">Jobs</a><a href="#">Messaging</a><a href="#">Notifications</a></nav>
<main>
  <h1>Backend Engineer</h1><p>Practice Corp · Bengaluru, Karnataka, India · 2 hours ago · 14 applicants</p>
  <button id="easy" type="button" aria-label="Easy Apply to this job">Easy Apply</button> <button type="button">Save</button>
  <h2>About the job</h2><p>Node.js, TypeScript, PostgreSQL. 1 to 3 years. Build and run APIs.</p>
  <p><a href="#">Show more</a> · <a href="#">See how you compare to other applicants</a> · <a href="#">Practice Corp company page</a></p>
</main>
<div class="backdrop" id="backdrop"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="title">
  <h2 id="title">Apply to Practice Corp</h2><div class="artdeco-loader" id="loader" role="progressbar" aria-label="Loading"></div><p id="progress" aria-live="polite"></p>
  <form id="flow" onsubmit="return false">
    <div class="step" data-step="0"><h3>Contact info</h3>
      <label for="email">Email address *</label><select id="email" required><option value="">Select an option</option><option>candidate@example.com</option></select>
      <label for="code">Phone country code *</label><select id="code" required><option value="">Select an option</option><option>India (+91)</option><option>United States (+1)</option></select>
      <label for="phone">Mobile phone number *</label><input id="phone" required></div>
    <div class="step" data-step="1"><h3>Resume</h3><p>Be sure to include an updated resume</p>
      <div class="file-row" role="button" tabindex="0" id="selected-file">PDF <span id="file-name">practice_resume.pdf</span> <span id="file-date">11/30/2026</span></div>
      <label for="resume" role="button" class="upload" id="upload-resume">Upload resume</label><input id="resume" type="file" class="vh"></div>
    <div class="step" data-step="2"><h3>Additional questions</h3>
      <label for="years_node">How many years of work experience do you have with Node.js? *</label><input id="years_node" inputmode="numeric" required>
      <label for="years_java">How many years of work experience do you have with Java? *</label><input id="years_java" inputmode="numeric" value="3" required>
      <label for="authorized">Are you legally authorized to work in India? *</label><select id="authorized" required><option value="">Select an option</option><option>Yes</option><option>No</option></select>
      <label for="sponsor">Will you now or in the future require sponsorship? *</label><select id="sponsor" required><option value="">Select an option</option><option>Yes</option><option>No</option></select>
      <label for="ctc">What is your expected CTC in LPA? *</label><input id="ctc" inputmode="numeric" required></div>
    <div class="step" data-step="3"><h3>Review your application</h3><div id="summary"></div>
      <label><input id="follow" type="checkbox" checked> Follow Practice Corp to stay up to date with their page.</label></div>
    <p class="error" id="error" role="alert"></p>
    <div class="row"><button type="button" id="back">Back</button><button type="button" id="next" aria-label="Continue to next step">Next</button>
      <button type="button" id="review" aria-label="Review your application">Review</button><button type="submit" id="submit" aria-label="Submit application">Submit application</button></div>
  </form>
  <button type="button" id="dismiss" aria-label="Dismiss">Close</button>
</div></div>
<p id="done" style="text-align:center"></p>
<script>
let step=0;let rerenders=0;let preselected=true;const steps=[...document.querySelectorAll('.step')];const $=id=>document.getElementById(id);
const state=()=>{const s={step:String(step),opened:String($('backdrop').classList.contains('open')),submitted:$('done').textContent?'true':'false',rerenders:String(rerenders)};
  for(const el of document.querySelectorAll('#flow input,#flow select'))s[el.id]=el.type==='checkbox'?String(el.checked):el.type==='file'?(el.files&&el.files[0]?el.files[0].name:preselected?'practice_resume.pdf (pre-selected)':''):el.value;return s;};
const report=()=>fetch('/test/easy-apply-state',{method:'POST',headers:{'content-type':'application/json','x-asterick':'1'},body:JSON.stringify(state())}).catch(()=>{});
const show=()=>{steps.forEach((el,i)=>el.classList.toggle('on',i===step));$('progress').textContent='Step '+(step+1)+' of '+steps.length;
  $('back').style.display=step?'':'none';$('next').style.display=step<2?'':'none';$('review').style.display=step===2?'':'none';$('submit').style.display=step===3?'':'none';
  if(step===3)$('summary').textContent=Object.entries(state()).filter(([k])=>!['step','opened','submitted','follow'].includes(k)).map(([k,v])=>k+': '+v).join(' | ');report();};
const valid=()=>{if(step===1&&!preselected&&!($('resume').files&&$('resume').files.length)){$('error').textContent='Please upload a resume';return false;}
  for(const el of steps[step].querySelectorAll('[required]')){const empty=!el.value.trim();
  if(empty){$('error').textContent='Please enter a valid answer for: '+document.querySelector('label[for='+el.id+']').textContent;return false;}
  if(el.inputMode==='numeric'&&!/^\\d+$/.test(el.value.trim())){$('error').textContent='Enter a whole number for: '+document.querySelector('label[for='+el.id+']').textContent;return false;}}
  $('error').textContent='';return true;};
// Like LinkedIn: the dialog shows a spinner (and only Dismiss) while a step loads.
const loadThen=(ms,after)=>{$('loader').style.display='block';$('flow').style.display='none';$('progress').textContent='';
  setTimeout(()=>{$('loader').style.display='none';$('flow').style.display='';after();},ms);};
// Re-render the questions: fresh nodes with the same values, as React does. Old refs stop existing.
const rerenderQuestions=()=>{for(const el of [...steps[2].querySelectorAll('input,select')]){const fresh=el.cloneNode(true);fresh.removeAttribute('data-asterick-ref');fresh.value=el.value;el.replaceWith(fresh);}rerenders++;report();};
$('easy').onclick=()=>{step=0;$('backdrop').classList.add('open');loadThen(2500,show);};
$('next').onclick=$('review').onclick=()=>{if(valid())loadThen(1000,()=>{step++;show();if(step===2)setTimeout(rerenderQuestions,1500);});};
$('back').onclick=()=>{step--;$('error').textContent='';show();};
$('dismiss').onclick=()=>{$('backdrop').classList.remove('open');report();};
$('flow').addEventListener('submit',()=>{$('backdrop').classList.remove('open');$('done').textContent='Your application was sent to Practice Corp (practice page, nothing was sent).';report();});
$('resume').addEventListener('change',()=>{const file=$('resume').files[0];if(file){preselected=false;$('file-name').textContent=file.name;$('file-date').textContent=new Date().toLocaleDateString('en-US');}});
document.addEventListener('input',report);document.addEventListener('change',report);
</script></body></html>`;

export function mountTestEasyApply(app: Hono<any>) {
  app.get('/test/easy-apply', context => context.html(PAGE));
  app.post('/test/easy-apply-state', async context => { lastState = await context.req.json().catch(() => ({})) as Record<string, string>; return context.json({ ok: true }); });
  app.get('/test/easy-apply-state', context => context.json(lastState));
  app.delete('/test/easy-apply-state', context => { lastState = {}; return context.json({ ok: true }); });
}
