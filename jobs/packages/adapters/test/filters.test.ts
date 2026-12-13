import { describe, expect, it } from 'vitest';
import { matchesQuery, mentionsSkill, minYearsRequired, ruleFit } from '../src/filters.js';

describe('minYearsRequired', () => {
  it('takes the headline bar, not a secondary requirement', () => {
    expect(minYearsRequired('- 3+ years of non-internship professional software development experience\n- 2+ years of non-internship design or architecture experience')).toBe(3);
  });
  it('ignores company-age phrases', () => {
    expect(minYearsRequired('Over the last 20+ years, our company has grown. Requirements: 1+ years of experience with Node.js')).toBe(1);
  });
  it('handles ranges and "minimum of"', () => {
    expect(minYearsRequired('We need 2-4 years of experience building APIs')).toBe(2);
    expect(minYearsRequired('Minimum of 5 years of professional experience')).toBe(5);
    expect(minYearsRequired('No requirement stated')).toBeNull();
  });
});

describe('matchesQuery synonyms', () => {
  const job = (title: string) => ({ title }) as never;
  it('treats developer/SDE/engineer as the same role word', () => {
    expect(matchesQuery(job('Backend Developer'), 'backend engineer')).toBe(true);
    expect(matchesQuery(job('SDE I'), 'software engineer')).toBe(true);
    expect(matchesQuery(job('Product Designer'), 'software engineer OR backend engineer')).toBe(false);
  });
});

describe('ruleFit', () => {
  const profile = { location: 'Bengaluru, India', yearsExperience: 1, targetRoles: ['DevOps Engineer', 'Software Engineer'], skills: ['Python', 'Docker', 'CI/CD', 'Git', 'Prometheus', 'Grafana', 'PostgreSQL', 'Redis', 'Kafka', 'React.js', 'AWS (EC2, S3)', 'C++'] };
  const posting = (title: string, description: string) => ({ title, description, location: 'Bengaluru', source: 'ashby', companyName: 'X', canonicalUrl: 'https://x.test', postedAt: null }) as never;

  it('does not give every good match the same clamped 100', () => {
    // The two jobs that both read 100 in the queue (audit A-06): years in reach, six or seven skills, a target role.
    const devops = ruleFit(posting('DevOps Engineer | Junior - Mid', '2+ years of experience. Python, Docker, CI/CD, Git, Prometheus, Grafana.'), profile);
    const infra = ruleFit(posting('Software Engineer, Infrastructure', '2+ years of experience. Python, PostgreSQL, Redis, CI/CD, Prometheus, Grafana, Kafka.'), profile);
    expect(devops.score).toBe(88);
    expect(infra.score).toBe(91);
    expect(devops.score).not.toBe(infra.score);
    expect(devops.verdict).toBe('apply');
  });

  it('reaches 100 only with every part at its best', () => {
    const all = 'Python Docker CI/CD Git Prometheus Grafana PostgreSQL Redis Kafka React AWS';
    expect(ruleFit(posting('DevOps Engineer', `1+ years of experience. ${all}`), profile).score).toBe(100);
  });

  it('matches skills as whole words', () => {
    expect(mentionsSkill('digital transformation', 'Git')).toBe(false);
    expect(mentionsSkill('git and github', 'Git')).toBe(true);
    expect(mentionsSkill('we use react and node', 'React.js')).toBe(true);
    expect(mentionsSkill('modern c++ and rust', 'C++')).toBe(true);
    expect(mentionsSkill('aws lambda', 'AWS (EC2, S3)')).toBe(true);
    const chef = ruleFit(posting('Chef Instructor', 'Teach digital cooking classes.'), profile);
    expect(chef.reasons.some(reason => reason.startsWith('Stack overlap'))).toBe(false);
  });
});
