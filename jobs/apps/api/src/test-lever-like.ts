import type { Hono } from 'hono';

/**
 * A local practice page shaped like a Lever job: a job page whose Apply link opens a NEW TAB, and an
 * application form with the traits that broke a real run:
 *  - "Current location" throws away any text that was not picked from its suggestion list
 *    (suggestions appear ~400 ms after typing; a small ".dropdown-loading" element shows while searching;
 *    "No location found" sits in a hidden node inside the label);
 *  - Yes/No radio groups whose inputs carry no label of their own (the question is in the container);
 *  - a pronoun checkbox group with a legend, a required textarea, a label-style resume upload.
 * Nothing is sent anywhere; the page reports what is filled to /test/lever-like-state.
 */
let lastState: Record<string, string> = {};

const JOB_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Backend Engineer - Practice Corp</title>
<style>body{font-family:system-ui;max-width:720px;margin:32px auto;padding:0 16px}a.apply{display:inline-block;padding:10px 18px;background:#1d6ef2;color:#fff;text-decoration:none;border-radius:4px}</style></head>
<body><h1>Backend Engineer</h1><p>Practice Corp - Bengaluru, India - Full-time</p>
<p>Build APIs in Node.js and TypeScript.</p>
<a class="apply" href="/test/lever-like/apply" target="_blank">APPLY FOR THIS JOB</a>
<p><a href="#">Practice Corp Home Page</a></p></body></html>`;

const APPLY_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Practice Corp - Backend Engineer</title>
<style>
body{font-family:system-ui;max-width:720px;margin:32px auto;padding:0 16px}
.application-question{margin:18px 0;position:relative}.application-label{font-weight:600;margin-bottom:6px}
input[type=text],input[type=email],textarea{width:100%;padding:8px;font:inherit;box-sizing:border-box}
ul{list-style:none;padding:0;margin:0}li label{font-weight:400;display:inline-flex;gap:6px}
.dropdown-results{position:absolute;left:0;right:0;background:#fff;border:1px solid #bbb;z-index:5;display:none}
.dropdown-results.open{display:block}.dropdown-location{padding:8px;cursor:pointer}.dropdown-location:hover{background:#eef}
.dropdown-loading{display:none;width:16px;height:16px;border:2px solid #ccc;border-top-color:#1d6ef2;border-radius:50%;animation:spin 1s linear infinite;position:absolute;right:8px;top:34px}
.dropdown-loading.on{display:block}@keyframes spin{to{transform:rotate(360deg)}}
.upload{display:inline-block;padding:8px 14px;border:1px solid #1d6ef2;color:#1d6ef2;cursor:pointer;border-radius:4px}
input[type=file]{position:absolute;width:1px;height:1px;opacity:0}
.error{color:#b00020}
</style></head><body>
<h1>Backend Engineer</h1>
<form id="application" novalidate>
 <div class="application-question"><label class="application-label" for="resume">Resume/CV <span>✱</span></label>
  <label class="upload" for="resume" role="button">ATTACH RESUME/CV</label><input id="resume" name="resume" type="file">
  <div class="resume-note" style="display:none">Couldn't auto-read resume. Analyzing...</div></div>
 <div class="application-question"><label><div class="application-label">Full name <span>✱</span></div><input id="name" name="name" type="text" required></label></div>
 <fieldset class="application-question"><legend class="application-label">Pronouns</legend><ul>
  <li><label><input type="checkbox" name="pronouns" value="He/him"> He/him</label></li>
  <li><label><input type="checkbox" name="pronouns" value="She/her"> She/her</label></li>
  <li><label><input type="checkbox" name="pronouns" value="They/them"> They/them</label></li></ul></fieldset>
 <div class="application-question"><label><div class="application-label">Email <span>✱</span></div><input id="email" name="email" type="email" required></label></div>
 <div class="application-question"><label><div class="application-label">Phone <span>✱</span></div><input id="phone" name="phone" type="text" required></label></div>
 <div class="application-question" id="location-question"><label for="location-input"><div class="application-label">Current location <span>✱</span>
   <div class="dropdown-no-results" style="display:none">No location found. Try entering a different location</div></div></label>
  <input id="location-input" name="location" type="text" autocomplete="off" required>
  <input id="selected-location" name="selectedLocation" type="hidden">
  <div class="dropdown-loading" id="loading"></div><div class="dropdown-results" id="results"></div></div>
 <div class="application-question"><label><div class="application-label">Current company <span>✱</span></div><input id="company" name="company" type="text" required></label></div>
 <div class="application-question"><div class="application-label">Are you legally authorized to work in India? <span>✱</span></div><ul>
  <li><label><input type="radio" name="q1" value="Yes" required><span>Yes</span></label></li><li><label><input type="radio" name="q1" value="No" required><span>No</span></label></li></ul></div>
 <div class="application-question"><div class="application-label">Will you now or in the future require visa sponsorship? <span>✱</span></div><ul>
  <li><label><input type="radio" name="q2" value="Yes" required><span>Yes</span></label></li><li><label><input type="radio" name="q2" value="No" required><span>No</span></label></li></ul></div>
 <div class="application-question"><div class="application-label">Are you open to relocating? <span>✱</span></div><ul>
  <li><label><input type="radio" name="q3" value="Yes" required><span>Yes</span></label></li><li><label><input type="radio" name="q3" value="No" required><span>No</span></label></li></ul></div>
 <div class="application-question"><label><div class="application-label">What is your current CTC (fixed &amp; variable)? <span>✱</span></div><textarea id="ctc" name="ctc" rows="3" required></textarea></label></div>
 <p class="error" id="error" role="alert"></p>
 <button type="submit" id="submit">SUBMIT APPLICATION</button><p id="done"></p>
</form>
<script>
const $=id=>document.getElementById(id);
const places=['Bengaluru, Karnataka, India','Bengaluru Rural, India','Mumbai, Maharashtra, India'];
let timer;
const input=$('location-input');
input.addEventListener('input',()=>{
  $('selected-location').value='';
  clearTimeout(timer);$('results').className='dropdown-results';
  const text=input.value.trim().toLowerCase();if(!text){$('loading').classList.remove('on');return;}
  $('loading').classList.add('on');
  timer=setTimeout(()=>{
    $('loading').classList.remove('on');
    const hits=places.filter(place=>place.toLowerCase().startsWith(text.split(',')[0]));
    $('results').innerHTML=hits.map(place=>'<div class="dropdown-location">'+place+'</div>').join('');
    $('results').classList.toggle('open',hits.length>0);report();
  },400);
});
$('results').addEventListener('mousedown',event=>{
  const option=event.target.closest('.dropdown-location');if(!option)return;
  event.preventDefault();input.value=option.textContent;$('selected-location').value=option.textContent;$('results').className='dropdown-results';report();
});
// Like Lever: text that was not picked from the list is thrown away when the field loses focus or a script sets it.
input.addEventListener('blur',()=>{setTimeout(()=>{if(!$('selected-location').value){input.value='';}$('results').className='dropdown-results';report();},0);});
input.addEventListener('change',()=>{if(!$('selected-location').value){input.value='';report();}});
const state=()=>{const s={};for(const el of document.querySelectorAll('#application input,#application textarea')){
  if(el.type==='radio'){if(el.checked)s[el.name]=el.value;}else if(el.type==='checkbox'){if(el.checked)s[el.name]=(s[el.name]?s[el.name]+',':'')+el.value;}
  else if(el.type==='file')s[el.name]=el.files&&el.files[0]?el.files[0].name:'';else s[el.name]=el.value;}
  s.submitted=$('done').textContent?'true':'false';return s;};
const report=()=>fetch('/test/lever-like-state',{method:'POST',headers:{'content-type':'application/json','x-asterick':'1'},body:JSON.stringify(state())}).catch(()=>{});
document.addEventListener('input',report);document.addEventListener('change',report);
$('application').addEventListener('submit',event=>{event.preventDefault();
  const s=state();const missing=['name','email','phone','location','selectedLocation','company','q1','q2','q3','ctc'].filter(key=>!s[key]);
  if(missing.length){$('error').textContent='Please complete: '+missing.join(', ');return;}
  $('error').textContent='';$('done').textContent='Application submitted! (practice page, nothing was sent)';report();});
report();
</script></body></html>`;

export function mountTestLeverLike(app: Hono<any>) {
  app.get('/test/lever-like', context => context.html(JOB_PAGE));
  app.get('/test/lever-like/apply', context => context.html(APPLY_PAGE));
  app.post('/test/lever-like-state', async context => { lastState = await context.req.json().catch(() => ({})) as Record<string, string>; return context.json({ ok: true }); });
  app.get('/test/lever-like-state', context => context.json(lastState));
  app.delete('/test/lever-like-state', context => { lastState = {}; return context.json({ ok: true }); });
}
