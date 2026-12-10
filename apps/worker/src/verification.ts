import type { SubmissionEvidence } from '@applyer/shared';

export const verificationDelaysMs = [2 * 60_000, 60 * 60_000, 24 * 60 * 60_000] as const;
export type VerificationAttempt = { applicationId: string; attempt: 1 | 2 | 3; runAt: Date };

/** Enqueue all post-submit verification checks. A missing proof is not a failure or a retry. */
export function scheduleVerification(applicationId: string, submittedAt = new Date()): VerificationAttempt[] {
  return verificationDelaysMs.map((delay, index) => ({ applicationId, attempt: (index + 1) as 1 | 2 | 3, runAt: new Date(submittedAt.getTime() + delay) }));
}

/** Submit attempts are never blindly retried: verify first, then present an intervention. */
export function submissionRetryDisposition(evidence: SubmissionEvidence[]): 'verified' | 'verify_before_retry' {
  return evidence.some(item => item.kind !== 'user_attested') ? 'verified' : 'verify_before_retry';
}
