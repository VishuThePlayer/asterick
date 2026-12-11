import type { Hono } from 'hono';

/**
 * A fake US job that copies the awkward parts of real Lever/Ashby forms: a link that hides the
 * resume input, a "Start typing..." location box, US work-permission radios, an optional website and
 * a pre-ticked "Follow company" box. Every change is reported to /test/real-like-state. Sends nothing.
 */
let lastState: Record<string, string> = {};

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Fakeco - Backend Engineer (Austin, United States)</title>
<style>body{font-family:system-ui;max-width:640px;margin:32px auto;padding:0 16px}label,.q{display:block;margin:14px 0 4px;font-weight:600}input[type=text],input[type=email],select{width:100%;padding:8px;font:inherit}
a.attach{display:inline-block;padding:8px 14px;border:1px solid #555;position:relative;cursor:pointer}a.attach input{position:absolute;opacity:0;width:1px;height:1px}
[role=listbox]{border:1px solid #999}[role=option]{padding:6px;cursor:pointer}button{margin-top:20px;padding:10px 18px}</style></head>
<body><h1>Backend Engineer (Austin, United States)</h1><p>Practice posting. <b>*</b> = required.</p>
<form id="application" onsubmit="event.preventDefault();window.sent=true;report();">
<label for="legal">Legal Name</label><input id="legal" type="text" required>
<label for="preferred">Preferred Name</label><input id="preferred" type="text" required>
<label for="email">Email</label><input id="email" type="email" required>
<div class="q">Resume/CV *</div><a class="attach" href="#" onclick="return false"><span id="attach-text">ATTACH RESUME/CV</span><input id="resume" type="file" tabindex="-1"></a>
<div><div class="q">Location</div><input id="location" type="text" role="combobox" aria-autocomplete="list" aria-controls="places" placeholder="Start typing..." autocomplete="off"><div id="places" role="listbox" hidden></div></div>
<label for="website">Website</label><input id="website" type="text">
<fieldset><legend>Are you authorized to work in the United States for any employer? *</legend><label><input type="radio" name="authorized" value="Yes" required> Yes</label><label><input type="radio" name="authorized" value="No"> No</label></fieldset>
<fieldset><legend>Will you now or in the future require visa sponsorship? *</legend><label><input type="radio" name="sponsor" value="Yes" required> Yes</label><label><input type="radio" name="sponsor" value="No"> No</label></fieldset>
<label><input id="follow" type="checkbox" checked> Follow Fakeco to stay up to date with their page.</label>
<button type="submit">Submit application</button></form>
<script>
const $=id=>document.getElementById(id);
const radio=name=>(document.querySelector('input[name='+name+']:checked')||{}).value||'';
let picked='';
function report(){const file=$('resume').files[0];const state={legal:$('legal').value,preferred:$('preferred').value,email:$('email').value,resume:file?file.name:'',location:picked,website:$('website').value,authorized:radio('authorized'),sponsor:radio('sponsor'),follow:String($('follow').checked),submitted:String(!!window.sent)};
fetch('/test/real-like-state',{method:'POST',headers:{'content-type':'application/json','x-asterick':'1'},body:JSON.stringify(state)}).catch(()=>{});}
$('location').addEventListener('input',()=>{picked='';const typed=$('location').value.toLowerCase();const hits=['Bengaluru, Karnataka, India','Austin, Texas, United States'].filter(p=>typed&&p.toLowerCase().includes(typed));
$('places').innerHTML=hits.map(p=>'<div role="option">'+p+'</div>').join('');$('places').hidden=!hits.length;});
$('places').addEventListener('mousedown',e=>{const option=e.target.closest('[role=option]');if(!option)return;e.preventDefault();picked=option.textContent;$('location').value=picked;$('places').hidden=true;report();});
$('resume').addEventListener('change',()=>{const file=$('resume').files[0];if(file)$('attach-text').textContent=file.name;});
document.addEventListener('input',report);document.addEventListener('change',report);setInterval(report,1500);
</script></body></html>`;

export function mountTestRealLike(app: Hono<any>) {
  app.get('/test/real-like', context => context.html(HTML));
  app.post('/test/real-like-state', async context => { lastState = await context.req.json().catch(() => ({})) as Record<string, string>; return context.json({ ok: true }); });
  app.get('/test/real-like-state', context => context.json(lastState));
  app.delete('/test/real-like-state', context => { lastState = {}; return context.json({ ok: true }); });
}
