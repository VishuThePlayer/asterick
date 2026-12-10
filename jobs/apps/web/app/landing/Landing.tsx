'use client';

import { useEffect, useRef, useState } from 'react';

/* ---------- scripted agent demo (hero) ---------- */

type Step = { log: string; field?: number; value?: string; ask?: boolean };
const FIELDS = ['Full name', 'Email', 'Country of residence', 'Authorized to work in India?', 'Resume'];
const SCRIPT: Step[] = [
  { log: 'Navigated to job-boards.greenhouse.io' },
  { log: 'Read page · 14 fields' },
  { log: 'Filled Full name', field: 0, value: 'Asha Rao' },
  { log: 'Filled Email', field: 1, value: 'asha.rao@example.com' },
  { log: 'Selected India', field: 2, value: 'India' },
  { log: 'Selected Yes', field: 3, value: 'Yes' },
  { log: 'Uploaded resume', field: 4, value: 'asha_rao_resume.pdf' },
  { log: 'Needs you · Submit application?', ask: true },
];
const ROW = 50;

function AgentDemo() {
  const [step, setStep] = useState(0);
  const [typed, setTyped] = useState(0);
  const [approved, setApproved] = useState(false);
  const [values, setValues] = useState<string[]>([]);
  const reduce = useRef(false);

  useEffect(() => { reduce.current = window.matchMedia('(prefers-reduced-motion: reduce)').matches; }, []);

  useEffect(() => {
    const current = SCRIPT[step];
    if (!current) return;
    let timer: ReturnType<typeof setTimeout>;
    if (current.ask) {
      timer = setTimeout(() => {
        setApproved(true);
        timer = setTimeout(() => { setApproved(false); setValues([]); setTyped(0); setStep(0); }, 2200);
      }, 2600);
    } else if (current.value !== undefined && typed < current.value.length) {
      timer = setTimeout(() => setTyped(count => count + 1), reduce.current ? 0 : 38);
    } else {
      timer = setTimeout(() => {
        if (current.field !== undefined && current.value !== undefined) {
          const index = current.field; const value = current.value;
          setValues(list => { const next = [...list]; next[index] = value; return next; });
        }
        setTyped(0);
        setStep(index => index + 1);
      }, current.value !== undefined ? 420 : 900);
    }
    return () => clearTimeout(timer);
  }, [step, typed]);

  const current = SCRIPT[step];
  const activeField = current?.field ?? (current?.ask ? FIELDS.length : -1);
  const cursorY = activeField < 0 ? 6 : current?.ask ? 286 : 46 + activeField * ROW;
  const cursorX = activeField < 0 ? 84 : current?.ask ? 30 : 78;
  const log = SCRIPT.slice(0, step + 1).slice(-5);

  return (
    <div className="lp-demo" aria-hidden="true">
      <div className="lp-demo-bar">
        <span className="lp-sq" /> <span className="lp-mono">job-boards.greenhouse.io / software-engineer</span>
        <span className="lp-demo-state lp-mono">{current?.ask ? (approved ? 'APPROVED' : 'NEEDS YOU') : 'RUNNING'}</span>
      </div>
      <div className="lp-demo-body">
        <div className="lp-form">
          {FIELDS.map((label, index) => {
            const typing = current?.field === index && current.value !== undefined;
            const text = typing ? current.value!.slice(0, typed) : values[index] ?? '';
            return (
              <div className={`lp-field${typing ? ' on' : ''}${values[index] ? ' done' : ''}`} key={label}>
                <span className="lp-label">{label}</span>
                <span className="lp-input">{text}{typing && <i className="lp-caret" />}</span>
              </div>
            );
          })}
          <div className={`lp-submit${current?.ask ? ' on' : ''}${approved ? ' ok' : ''}`}>{approved ? 'Submitted' : 'Submit application'}</div>
          <span className="lp-cursor" style={{ transform: `translate(${cursorX}cqw, ${cursorY}px)` }} />
        </div>
        <div className="lp-log">
          <span className="lp-label">Agent</span>
          <ol>
            {log.map((item, index) => {
              const last = index === log.length - 1;
              return <li key={item.log} className={last ? (item.ask ? 'ask' : 'now') : 'past'}><span className="lp-dot" />{item.log}</li>;
            })}
          </ol>
          <div className={`lp-ask${current?.ask ? ' on' : ''}`}>
            <span className="lp-label">Approval</span>
            <p>Submit this application to Benchmark Corp?</p>
            <div className="lp-ask-row"><span className={`lp-key${approved ? ' hit' : ''}`}>Approve</span><span className="lp-key ghost">Deny</span></div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- small motion helpers ---------- */

function CountUp({ to, suffix = '' }: { to: number; suffix?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [value, setValue] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setValue(to); return; }
    const observer = new IntersectionObserver(entries => {
      if (!entries[0]?.isIntersecting) return;
      observer.disconnect();
      const started = performance.now();
      const frame = (now: number) => {
        const progress = Math.min(1, (now - started) / 900);
        setValue(Math.round(to * (1 - Math.pow(1 - progress, 3))));
        if (progress < 1) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }, { threshold: 0.6 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [to]);
  return <span ref={ref}>{value}{suffix}</span>;
}

function useReveal() {
  useEffect(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>('[data-reveal]')];
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) { nodes.forEach(node => node.classList.add('in')); return; }
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) { entry.target.classList.add('in'); observer.unobserve(entry.target); }
    }, { threshold: 0.18, rootMargin: '0px 0px -6% 0px' });
    nodes.forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, []);
}

/* ---------- content ---------- */

const STEPS = [
  { title: 'Find', text: 'Reads company career boards directly and filters by how recently a role was posted, down to hours.', spec: 'Greenhouse · Lever · Ashby · Workday +4' },
  { title: 'Rank', text: 'Scores each role against your resume. Roles asking for more years than you have are marked, not hidden.', spec: 'rules first, model second' },
  { title: 'Fill', text: 'Drives your own browser with a visible cursor: text fields, dropdowns, resume upload.', spec: 'side panel extension' },
  { title: 'Ask', text: 'Stops for anything that is yours to decide: a missing answer, a CAPTCHA, and always before Submit.', spec: 'approve · deny · type' },
  { title: 'Track', text: 'Every application lands in a board with follow-up dates, so nothing goes quiet without you noticing.', spec: 'saved → applied → interview' },
];
const SOURCES = ['Greenhouse', 'Lever', 'Ashby', 'Workday', 'SmartRecruiters', 'Recruitee', 'Keka', 'amazon.jobs', 'Job-alert email', 'Funding news', 'Hiring posts'];

export default function Landing() {
  useReveal();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <div className="lp">
      <div className="lp-grid" aria-hidden="true"><i /><i /><i /><i /></div>

      <header className={`lp-top${scrolled ? ' ruled' : ''}`}>
        <a className="lp-brand" href="/landing"><span className="lp-sq" />applyer</a>
        <nav>
          <a href="#how">How it works</a>
          <a href="#honest">Honest answers</a>
          <a href="#engine">Engine</a>
        </nav>
        <a className="lp-btn" href="/">Open workspace</a>
      </header>

      <main>
        <section className="lp-hero">
          <p className="lp-label lp-rise" style={{ animationDelay: '60ms' }}>Job application agent · runs on your machine</p>
          <h1>
            <span className="lp-line"><span style={{ animationDelay: '120ms' }}>Be in the first</span></span>
            <span className="lp-line"><span style={{ animationDelay: '220ms' }}>hundred applicants.</span></span>
          </h1>
          <div className="lp-hero-cols">
            <div className="lp-hero-copy lp-rise" style={{ animationDelay: '420ms' }}>
              <p>Applyer watches company career boards for roles posted in the last few hours, fills the application in your own browser, and stops to ask you before it submits.</p>
              <div className="lp-cta">
                <a className="lp-btn lg" href="/">Open workspace</a>
                <a className="lp-link" href="#how">See how it works <span aria-hidden="true">↓</span></a>
              </div>
              <dl className="lp-facts">
                <div><dt>Runs</dt><dd>locally, in your browser</dd></div>
                <div><dt>Submits</dt><dd>only after you approve</dd></div>
                <div><dt>Answers</dt><dd>from your resume, never invented</dd></div>
              </dl>
            </div>
            <div className="lp-rise" style={{ animationDelay: '520ms' }}><AgentDemo /></div>
          </div>
        </section>

        <section className="lp-strip" data-reveal>
          <div><span className="lp-label">Career-board sources</span><b><CountUp to={8} /></b><em>read directly, no scraping of logins</em></div>
          <div><span className="lp-label">Test form, local model</span><b><CountUp to={24} suffix=" s" /></b><em>15 fields, start to approval</em></div>
          <div><span className="lp-label">Fields correct</span><b><CountUp to={15} />/15</b><em>on the built-in benchmark form</em></div>
          <div><span className="lp-label">Approval before submit</span><b><CountUp to={1} /></b><em>every time, checked on the real button</em></div>
        </section>

        <div className="lp-ticker" aria-hidden="true">
          <div>{[...SOURCES, ...SOURCES].map((name, index) => <span key={index}><i className="lp-sq sm" />{name}</span>)}</div>
        </div>

        <section className="lp-section" id="how">
          <header data-reveal>
            <span className="lp-label">01 — How it works</span>
            <h2>Five steps. You hold the last one.</h2>
          </header>
          <ol className="lp-steps">
            {STEPS.map((step, index) => (
              <li key={step.title} data-reveal style={{ transitionDelay: `${index * 70}ms` }}>
                <span className="lp-n">{String(index + 1).padStart(2, '0')}</span>
                <h3>{step.title}</h3>
                <p>{step.text}</p>
                <span className="lp-spec">{step.spec}</span>
              </li>
            ))}
          </ol>
        </section>

        <section className="lp-section lp-split" id="honest">
          <header data-reveal>
            <span className="lp-label">02 — Honest answers</span>
            <h2>It asks. It doesn&rsquo;t make things up.</h2>
            <p>When a form asks about experience your resume doesn&rsquo;t show, Applyer stops and offers two drafts: a plain honest one, and the strongest version that is still true. You pick, or write your own.</p>
            <ul className="lp-rules">
              <li><span className="lp-sq sm" />Hypothetical questions are answered for you, in your voice.</li>
              <li><span className="lp-sq sm" />A named technology must be on your resume before it says yes.</li>
              <li><span className="lp-sq sm" />Cover letters follow a ban list of phrases that read as machine-written.</li>
            </ul>
          </header>
          <div className="lp-prompt" data-reveal>
            <div className="lp-prompt-head"><span className="lp-sq" /><span className="lp-mono">NEEDS YOU</span><span className="lp-mono dim">question 2 of 3</span></div>
            <p className="lp-q">Have you managed multi-cluster Kubernetes environments?</p>
            <p className="lp-why">Your profile shows related but not direct experience.</p>
            <div className="lp-choice pick"><span className="lp-n">1</span><div><b>Honest</b><span>No, not multi-cluster. I run single-host Docker deployments and have set up CI for them.</span></div></div>
            <div className="lp-choice"><span className="lp-n">2</span><div><b>Stretch, still true</b><span>Not yet across clusters. I deploy containerised services in production and understand the networking it involves.</span></div></div>
            <div className="lp-type"><span className="lp-mono dim">or type your own</span><i className="lp-caret" /></div>
          </div>
        </section>

        <section className="lp-section" id="engine">
          <header data-reveal>
            <span className="lp-label">03 — Engine</span>
            <h2>Your models, your machine.</h2>
            <p>Use a fast hosted model, a model running on your own GPU, or both. When the hosted quota runs out, the local one takes over.</p>
          </header>
          <div className="lp-engine" data-reveal>
            <div><span className="lp-label">Hosted</span><h3>Groq</h3><p>Chat, planning and scoring at high speed, inside the free rate limits.</p></div>
            <div className="on"><span className="lp-label">Both</span><h3>Split the work</h3><p>Local model drives the browser, hosted model handles the conversation.</p></div>
            <div><span className="lp-label">Local</span><h3>llama.cpp</h3><p>Runs on your GPU. A memory watchdog stops it before your machine struggles.</p></div>
          </div>
          <ul className="lp-safety" data-reveal>
            <li><span className="lp-label">Passwords</span><p>Kept in an encrypted vault on disk. The model never sees them.</p></li>
            <li><span className="lp-label">Submit</span><p>The extension checks the real button under the cursor, not what the model says it is.</p></li>
            <li><span className="lp-label">Stuck</span><p>If the agent stops making progress it says so and asks what to do.</p></li>
            <li><span className="lp-label">Queue</span><p>Applications run one at a time in the background and survive a restart.</p></li>
          </ul>
        </section>

        <section className="lp-end" data-reveal>
          <h2>Good candidates get seen<br />when they show up first.</h2>
          <a className="lp-btn lg" href="/">Open workspace</a>
        </section>
      </main>

      <footer className="lp-foot">
        <span className="lp-brand"><span className="lp-sq" />applyer</span>
        <span className="lp-mono dim">Runs locally · no account · your data stays on your disk</span>
      </footer>
    </div>
  );
}
