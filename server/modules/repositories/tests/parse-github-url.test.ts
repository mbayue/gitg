import { describe, expect, it } from 'bun:test';
import { parseGitHubUrl } from '../index';

describe('parseGitHubUrl', () => {
  it.each([
    'octocat/Hello-World',
    'https://github.com/octocat/Hello-World',
    'https://github.com/octocat/Hello-World.git',
    'https://github.com/octocat/Hello-World/',
    'http://github.com/octocat/Hello-World',
    'https://www.github.com/octocat/Hello-World',
    'https://github.com/octocat/Hello-World.git/',
  ])('parses the owner/repo form %p', (input) => {
    expect(parseGitHubUrl(input)).toEqual({ owner: 'octocat', repo: 'Hello-World' });
  });

  it.each([
    ['https://github.com/octocat/Hello-World/tree/main', 'main'],
    ['https://github.com/octocat/Hello-World/tree/main/', 'main'],
    ['https://github.com/octocat/Hello-World/tree/feature/add-file-tree', 'feature/add-file-tree'],
    [
      'https://github.com/octocat/Hello-World/tree/feature%2Fadd-file-tree',
      'feature/add-file-tree',
    ],
    ['https://github.com/octocat/Hello-World/tree/v1.2.3', 'v1.2.3'],
    ['https://github.com/octocat/Hello-World/tree/main#readme', 'main'],
    ['https://github.com/octocat/Hello-World/tree/main?tab=readme', 'main'],
  ])('parses the /tree/<ref> form %p', (input, ref) => {
    expect(parseGitHubUrl(input)).toEqual({ owner: 'octocat', repo: 'Hello-World', ref });
  });

  it('trims surrounding whitespace', () => {
    expect(parseGitHubUrl('  octocat/Hello-World  ')).toEqual({
      owner: 'octocat',
      repo: 'Hello-World',
    });
  });

  it.each([
    '',
    '   ',
    'octocat',
    'octocat/',
    '/Hello-World',
    'octocat/Hello-World/blob/main/README.md',
    'https://github.com/octocat/Hello-World/issues',
    'https://github.com/octocat/Hello-World/pulls',
    'https://gitlab.com/octocat/Hello-World',
    'https://github.com/-invalid/Hello-World',
    'https://github.com/octocat/..',
    'not a url',
    'ftp://github.com/octocat/Hello-World',
    'https://github.com/octocat/Hello-World/tree/%E0%A4%A',
    'https://github.com/octocat/Hello-World/tree/a..b',
  ])('returns null for the unsupported input %p', (input) => {
    expect(parseGitHubUrl(input)).toBeNull();
  });

  it('normalizes owner/repo to GitHub handle and repo rules', () => {
    expect(parseGitHubUrl('My-Org/my.repo')).toEqual({ owner: 'My-Org', repo: 'my.repo' });
  });
});
