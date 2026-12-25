/**
 * The web net calculator (scripts/gen-legal-site.mjs → net-hesaplama.html) carries the app's own
 * net functions as browser code. These tests build the site, run the code found in the page and
 * compare it with the app's calculation.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { scoresFromEntries } from '../net-calc';
import { EXAM_SECTIONS, formatNet, totalNet, validateScore, YKS_EXAM_KINDS, type YksExamKind } from '../net';

const ROOT = path.join(__dirname, '..', '..', '..');
let html = '';

beforeAll(() => {
  const out = mkdtempSync(path.join(tmpdir(), 'etut-site-'));
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'gen-legal-site.mjs'), out]);
    html = readFileSync(path.join(out, 'net-hesaplama.html'), 'utf8');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}, 60_000);

/** What the page shows as the net of one section, computed only with the page's own code. */
function pageNet(kind: YksExamKind, questions: number, correct: string, wrong: string): string {
  const code = /<script id="net-kurali">([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (code === undefined) throw new Error('rule script not found');
  const run = new Function(
    'kind',
    'questions',
    'c',
    'w',
    `${code}
    const score = { questions, correct: parseCount(c), wrong: parseCount(w) };
    const error = validateScore(score);
    return error ?? formatNet(totalNet([score], kind));`,
  );
  return run(kind, questions, correct, wrong) as string;
}

function appNet(kind: YksExamKind, sectionId: string, correct: string, wrong: string): string {
  const score = scoresFromEntries(kind, { [sectionId]: { correct, wrong } }).filter((s) => s.sectionId === sectionId);
  return validateScore(score[0]) ?? formatNet(totalNet(score, kind));
}

describe('web net calculator', () => {
  it.each([
    ['40', '0', '40'],
    ['30', '8', '28'],
    ['30', '7', '28,25'],
    ['0', '40', '-10'],
    ['', '', '0'],
    ['35', '6', 'too_many'],
    ['1,5', '0', 'not_integer'],
    ['-3', '0', 'not_integer'],
  ])('%s correct, %s wrong of 40 → %s, as in the app', (correct, wrong, expected) => {
    expect(pageNet('TYT', 40, correct, wrong)).toBe(expected);
    expect(appNet('TYT', 'matematik', correct, wrong)).toBe(expected);
  });

  it('agrees with the app on every count of every section', () => {
    for (const kind of YKS_EXAM_KINDS) {
      for (const { id, questions } of EXAM_SECTIONS[kind]) {
        for (const [c, w] of [[questions, 0], [0, questions], [1, 3], [questions, 1]]) {
          expect(pageNet(kind, questions, `${c}`, `${w}`)).toBe(appNet(kind, id, `${c}`, `${w}`));
        }
      }
    }
  });

  it('shows the sections and question counts of the app', () => {
    for (const kind of YKS_EXAM_KINDS) {
      const paper = html.split(`data-kind="${kind}"`)[1].split('</fieldset>')[0];
      expect([...paper.matchAll(/data-questions="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(
        EXAM_SECTIONS[kind].map((s) => s.questions),
      );
      for (const { id } of EXAM_SECTIONS[kind]) expect(paper).toContain(`id="${kind}-${id}-correct"`);
    }
  });
});
