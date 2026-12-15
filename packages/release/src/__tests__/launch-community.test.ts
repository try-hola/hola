import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OWNED_DOCS } from '../docs/check';
import { sanitizePaths } from '../launch/sanitize';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const FORMS_DIR = '.github/DISCUSSION_TEMPLATE';
const ELEMENT_TYPES = new Set(['markdown', 'textarea', 'input', 'dropdown', 'checkboxes']);
const COMMUNITY_DOCS = ['docs/community/discussions.md', 'docs/community/guidelines.md', 'SUPPORT.md', 'CONTRIBUTING.md'];

type Element = { type?: string; id?: string; attributes?: Record<string, unknown>; validations?: { required?: boolean } };

/** Every problem with one discussion form, per contracts/discussion-forms.md. */
function formProblems(text: string): string[] {
  const problems: string[] = [];
  let doc: unknown;
  try {
    doc = Bun.YAML.parse(text);
  } catch (e) {
    return [`not YAML: ${(e as Error).message}`];
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['not a YAML mapping'];
  const form = doc as Record<string, unknown>;
  for (const k of Object.keys(form)) if (!['title', 'labels', 'body'].includes(k)) problems.push(`unexpected top-level key ${k}`);
  const body = form.body;
  if (!Array.isArray(body) || body.length === 0) return [...problems, 'body must be a non-empty list'];
  const ids = new Set<string>();
  let required = 0;
  (body as Element[]).forEach((el, i) => {
    if (!el || typeof el.type !== 'string' || !ELEMENT_TYPES.has(el.type)) problems.push(`body[${i}] has no valid type`);
    if (el.type === 'markdown') {
      if (typeof el.attributes?.value !== 'string') problems.push(`body[${i}] markdown needs attributes.value`);
      return;
    }
    if (!el.id) problems.push(`body[${i}] needs an id`);
    else if (!/^[A-Za-z0-9_-]+$/.test(el.id)) problems.push(`body[${i}] id ${el.id} may only use letters, digits, - and _`);
    else if (ids.has(el.id)) problems.push(`body[${i}] repeats id ${el.id}`);
    else ids.add(el.id);
    if (typeof el.attributes?.label !== 'string' || !el.attributes.label) problems.push(`body[${i}] needs attributes.label`);
    if (el.type === 'dropdown') {
      const opts = el.attributes?.options;
      if (!Array.isArray(opts) || opts.length === 0) problems.push(`body[${i}] dropdown needs options`);
      else if (opts.some((o) => typeof o !== 'string' || !o.trim()) || new Set(opts).size !== opts.length) {
        problems.push(`body[${i}] dropdown options must be unique, non-empty strings`);
      }
    }
    if (el.validations?.required === true) required++;
    if (el.type === 'checkboxes') {
      const opts = el.attributes?.options;
      if (!Array.isArray(opts) || opts.length === 0) problems.push(`body[${i}] checkboxes need options`);
      else if (opts.some((o: { label?: unknown }) => typeof o?.label !== 'string' || !o.label)) problems.push(`body[${i}] every checkbox needs a label`);
      else if (opts.some((o: { required?: boolean }) => o.required === true)) required++;
    }
  });
  if (required === 0) problems.push('no required element');
  const first = (body as Element[])[0];
  if (first?.type !== 'markdown' || !String(first.attributes?.value ?? '').includes('SECURITY.md')) {
    problems.push('the first element must be markdown that points to SECURITY.md');
  }
  return problems;
}

/** Slugs in the category table of docs/community/discussions.md (the form links name them). */
function plannedSlugs(): string[] {
  return [...read('docs/community/discussions.md').matchAll(/\]\(\.\.\/\.\.\/\.github\/DISCUSSION_TEMPLATE\/([a-z-]+)\.yml\)/g)].map((m) => m[1]!).sort();
}

describe('community entry point', () => {
  const forms = readdirSync(join(root, FORMS_DIR)).filter((f) => f.endsWith('.yml')).sort();

  test('one form per planned category, and the plan is help, requests, showcase, announcements', () => {
    expect(plannedSlugs()).toEqual(['announcements', 'help', 'requests', 'showcase']);
    expect(forms.map((f) => f.replace(/\.yml$/, ''))).toEqual(plannedSlugs());
  });

  test('every form is valid per the contract', () => {
    for (const f of forms) expect({ form: f, problems: formProblems(read(`${FORMS_DIR}/${f}`)) }).toEqual({ form: f, problems: [] });
  });

  test('the form checker rejects what the contract forbids', () => {
    expect(formProblems('name: x\nbody: []\n')).toEqual(['unexpected top-level key name', 'body must be a non-empty list']);
    expect(formProblems('body:\n  - type: textarea\n    attributes:\n      label: Q\n')).toEqual([
      'body[0] needs an id',
      'no required element',
      'the first element must be markdown that points to SECURITY.md',
    ]);
    const dup = 'body:\n  - type: markdown\n    attributes:\n      value: see SECURITY.md\n  - type: input\n    id: a\n    attributes:\n      label: A\n    validations:\n      required: true\n  - type: input\n    id: a\n    attributes:\n      label: B\n';
    expect(formProblems(dup)).toEqual(['body[2] repeats id a']);
    const bad = dup
      .replace('id: a\n    attributes:\n      label: B', 'id: b c\n    attributes:\n      label: B')
      .replace('  - type: input\n    id: a\n    attributes:\n      label: A', '  - type: dropdown\n    id: a\n    attributes:\n      label: A\n      options: [x, x]');
    expect(formProblems(bad)).toEqual(['body[1] dropdown options must be unique, non-empty strings', 'body[2] id b c may only use letters, digits, - and _']);
  });

  test('no community document makes a chat server a prerequisite, and security never goes to a public channel', () => {
    for (const p of COMMUNITY_DOCS) {
      const t = read(p);
      expect({ p, required: /(join|need|require)[^.\n]{0,40}\b(discord|slack|matrix)\b/i.test(t.replace(/no Discord[^.]*\./gi, '')) }).toEqual({ p, required: false });
      if (p.startsWith('docs/community/')) expect(t).toContain('SECURITY.md');
    }
    for (const f of forms) expect(read(`${FORMS_DIR}/${f}`)).not.toMatch(/discord/i);
  });

  test('SUPPORT.md, CONTRIBUTING.md and the issue chooser point to the community entry point', () => {
    expect(read('SUPPORT.md')).toContain('docs/community/guidelines.md');
    expect(read('SUPPORT.md')).toContain('docs/community/discussions.md');
    expect(read('CONTRIBUTING.md')).toContain('docs/community/guidelines.md');
    const chooser = Bun.YAML.parse(read('.github/ISSUE_TEMPLATE/config.yml')) as { contact_links: { name: string; url: string }[] };
    const urls = chooser.contact_links.map((l) => l.url);
    expect(urls).toContain('https://github.com/try-hola/hola/discussions');
    expect(urls).toContain('https://github.com/try-hola/hola/blob/main/SECURITY.md');
    expect(urls).toContain('https://github.com/try-hola/hola/blob/main/docs/community/guidelines.md');
  });

  test('the new documents are owned by the docs check', () => {
    for (const p of ['docs/community/discussions.md', 'docs/community/guidelines.md', 'docs/launch/README.md', 'docs/architecture-diagram.md']) {
      expect(OWNED_DOCS).toContain(p);
    }
  });

  test('launch and community material passes the sanitization check', () => {
    expect(sanitizePaths(['docs/launch', 'docs/community', FORMS_DIR, 'docs/architecture-diagram.md'].map((p) => join(root, p)), { base: root })).toEqual([]);
  });
});
