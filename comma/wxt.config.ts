import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  manifest: () => ({
    name: 'Comma',
    description: "Asterick's hands in your browser: reads pages and fills forms for your agents, and asks before submitting.",
    permissions: ['storage', 'scripting', 'tabs', 'tabGroups', 'activeTab', 'sidePanel', 'notifications', 'alarms', 'debugger', 'downloads', 'contentSettings', 'cookies'],
    // Local API and x.com (x_read_timeline reads profile pages, x_search calls its search endpoint with the csrf cookie); other sites are granted at runtime via "Allow on all sites".
    host_permissions: ['http://127.0.0.1:8787/*', 'https://x.com/*'],
    optional_host_permissions: ['<all_urls>'],
    icons: { 16: 'icon-16.png', 48: 'icon-48.png', 128: 'icon-128.png' },
    action: { default_title: 'Open Comma', default_icon: { 16: 'icon-16.png', 48: 'icon-48.png' } },
  }),
  vite: () => ({ plugins: [tailwindcss()] }),
});
