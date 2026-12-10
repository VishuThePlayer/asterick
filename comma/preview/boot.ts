import { installFakes } from './fake-browser';
import { SCENARIOS, type ScenarioName } from './fixtures';

// The fakes must exist before the panel's modules load: they read `browser` on import.
const name = (new URLSearchParams(location.search).get('scenario') ?? 'idle') as ScenarioName;
const scenario = SCENARIOS[name];
if (!scenario) throw new Error(`Unknown scenario "${name}". Try: ${Object.keys(SCENARIOS).join(', ')}`);
const setup = scenario(Date.now());
document.documentElement.style.width = `${new URLSearchParams(location.search).get('width') ?? 400}px`;
installFakes(setup);
await import('../entrypoints/sidepanel/main');

const frame = () => new Promise(done => requestAnimationFrame(done));
async function element(selector: string) {
  for (let tries = 0; tries < 300; tries++) {
    const found = document.querySelector<HTMLElement>(selector);
    if (found) return found;
    await frame();
  }
  throw new Error(`Nothing matches "${selector}"`);
}

for (const selector of setup.click ?? []) (await element(selector)).click();
if (setup.shiftClick) (await element(setup.shiftClick)).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
