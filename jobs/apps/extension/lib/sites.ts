export const supportedSites = {
  greenhouse: ['https://*.greenhouse.io/*'],
  lever: ['https://jobs.lever.co/*'],
  ashby: ['https://jobs.ashbyhq.com/*'],
  workday: ['https://*.myworkdayjobs.com/*'],
  icims: ['https://*.icims.com/*'],
  jobvite: ['https://*.jobvite.com/*'],
} as const;

export const runtimeContentMatches = Object.values(supportedSites).flat();
