import type { Metadata } from 'next';
import Landing from './Landing';
import './landing.css';

export const metadata: Metadata = {
  title: 'Applyer — the job application agent that runs on your machine',
  description: 'Applyer finds fresh openings, fills the application in your own browser, and asks you before it submits. Honest answers, your data stays local.',
};

export default function LandingPage() {
  return <Landing />;
}
