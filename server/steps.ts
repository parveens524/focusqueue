/**
 * Steps in three phases: how to start, the work, and how to finish. A step is
 * plain text, and "Start:" or "Finish:" in front places it. Pure, so the browser shares it.
 */
export const PHASES = ['Start', 'Do', 'Finish'] as const;
export type Phase = (typeof PHASES)[number];
export type Steps = Record<Phase, string[]>;

export function byPhase(list: string[]): Steps {
  const out: Steps = { Start: [], Do: [], Finish: [] };
  for (const step of list) {
    const m = /^(start|do|finish):\s+(.+)$/is.exec(step);
    const phase = PHASES.find((p) => p.toLowerCase() === m?.[1]!.toLowerCase()) ?? 'Do';
    out[phase].push(m ? m[2]! : step);
  }
  return out;
}

export const toList = (s: Steps): string[] => PHASES.flatMap((p) => s[p].map((step) => (p === 'Do' ? step : `${p}: ${step}`)));

/** One step per line. Pasted numbers and bullets are dropped. */
export const stepLines = (text: string): string[] => text.split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()).filter(Boolean);

/** A detail the suggestion needs, written as {name} inside its steps. */
export interface Ask { name: string; label: string; example: string }
const LINK: Ask = { name: 'link', label: 'Link to open', example: 'https://…' };
const FOLDER: Ask = { name: 'folder', label: 'Folder on this computer', example: '~/Documents/Practice' };

const SUGGESTIONS: { match: RegExp; asks: Ask[]; steps: string[] }[] = [
  { match: /\b(dsa|leetcode|geeksforgeeks|algorithms?)\b/i, asks: [LINK, FOLDER], steps: [
    'Start: Open {link}', 'Start: Read the problem and its examples', 'Start: Write down the constraints',
    'Say the simplest solution and its complexity', 'Find a better approach', 'Write the code', 'Run the examples', 'Try the edge cases', 'Submit it',
    'Finish: Open the terminal', 'Finish: Run `cd {folder}`', 'Finish: Run `claude`', 'Finish: Share the code and a description of it, and ask for a file with both',
    'Finish: Check the file', 'Finish: Raise a PR to GitHub'] },
  { match: /\bjobs?\b/i, asks: [{ ...FOLDER, label: 'Folder of your job tracker' }], steps: [
    'Start: Open the terminal', 'Start: Run `cd {folder}`', 'Start: Open your list of selected jobs',
    'Apply for the selected jobs', 'Apply on one more job site', 'Update the status of each job', 'Finish: Follow up on earlier applications'] },
  { match: /\bdeep dives?\b/i, asks: [], steps: [
    'Start: Pick one project', 'Start: Write the problem it solved in two sentences', 'Draw how it works', 'Explain one hard decision and what else you considered',
    'Write down the result in numbers', 'Finish: Explain it aloud in five minutes', 'Finish: Note one question you could not answer'] },
  { match: /\b(system design|design)\b/i, asks: [LINK], steps: [
    'Start: Open {link}', 'Start: Write the requirements in three lines', 'Start: Estimate the traffic and the data',
    'Draw the main parts', 'Trace one request through them', 'Choose how the data is stored', 'Find what breaks first and fix it',
    'Finish: Write down one trade-off', 'Finish: Explain the design aloud in two minutes'] },
  { match: /\b(read|reading|article|blog|paper|chapter)\b/i, asks: [LINK], steps: [
    'Start: Open {link}', 'Start: Skim the headings and choose what to read', 'Read it', 'Mark one thing you did not know',
    'Finish: Write one takeaway in Notes'] },
  { match: /\b(gym|workout|yoga|run|exercise)\b/i, asks: [], steps: [
    'Start: Change and fill a water bottle', 'Start: Warm up for five minutes', 'Do the main session', 'Finish: Cool down and stretch', 'Finish: Note what you did'] },
  { match: /\b(languages?|code|implement|build|fix|refactor|script|api)\b/i, asks: [FOLDER], steps: [
    'Start: Open the terminal', 'Start: Run `cd {folder}`', 'Start: Create a branch', 'Write the smallest version that works', 'Test it', 'Tidy it up',
    'Finish: Commit it', 'Finish: Raise a PR to GitHub'] },
  { match: /\b(reply|respond|email|call|message|follow[- ]?ups?)\b/i, asks: [], steps: [
    'Start: Reread the last message', 'Write down what you need from them', 'Send it', 'Finish: Note when to check again'] },
  { match: /\b(architecture|write|document|docs?|proposal|review|report)\b/i, asks: [LINK], steps: [
    'Start: Open {link}', 'Start: Write the main point in one sentence', 'List the sections', 'Write a rough first version', 'Fix the weakest part',
    'Finish: Read it once from the top', 'Finish: Share it'] },
];
const ANY = { asks: [LINK], steps: ['Start: Open {link}', 'Start: Write down what finished looks like', 'Do the smallest first part', 'Do the rest', 'Finish: Check the result', 'Finish: Note what comes next'] };

/** Small steps for a kind of task. The category decides, then the title. */
export function suggestSteps(category: string, title: string): { asks: Ask[]; steps: string[] } {
  const find = (text: string) => SUGGESTIONS.find((s) => s.match.test(text));
  const { asks, steps } = find(category) ?? find(title) ?? ANY;
  return { asks, steps };
}

/** Puts the answers in. A step whose detail was not given is left out. */
export const fillSteps = (steps: string[], answers: Record<string, string>): string[] =>
  steps.map((s) => s.replace(/\{(\w+)\}/g, (all, name: string) => answers[name]?.trim() || all)).filter((s) => !/\{\w+\}/.test(s));
