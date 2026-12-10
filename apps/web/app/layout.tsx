import type { Metadata, Viewport } from 'next';
import { RemoteGate } from './Remote';
import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import './globals.css';

export const metadata: Metadata = {
  title: 'Applyer — Application Operations',
  description: 'Evidence-backed job application operations.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#121211' };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en" data-theme="dark" className={[GeistSans.variable, GeistMono.variable].join(' ')}><body><RemoteGate>{children}</RemoteGate></body></html>;
}
