import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: () => ({
    name: 'Applyer Copilot',
    description: 'Your job-search agent: fills applications in your own browser, asks before submitting.',
    permissions: ['storage', 'scripting', 'tabs', 'tabGroups', 'activeTab', 'sidePanel', 'notifications', 'alarms', 'debugger'],
    // Local API only; job sites are granted at runtime via "Allow on all sites".
    host_permissions: ['http://127.0.0.1:8787/*'],
    optional_host_permissions: ['<all_urls>'],
    icons: { 16: 'icon-16.png', 48: 'icon-48.png', 128: 'icon-128.png' },
    action: { default_title: 'Open Applyer', default_icon: { 16: 'icon-16.png', 48: 'icon-48.png' } },
  }),
  vite: () => ({ plugins: [tailwindcss()] }),
});
