import { access, readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PERMISSION_CATALOGUE } from '../src/config/permissions.js';
import { newCollections } from '../src/models/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const errors = [];
let links = 0;

async function readDocs(base, paths) {
  const docs = new Map();
  for (const path of paths) {
    const file = resolve(base, path);
    const body = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n');
    docs.set(path, body);
    for (const [, url] of body.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/i.test(url)) continue;
      const target = decodeURIComponent(url.split('#')[0].replace(/^<|>$/g, ''));
      links++;
      try {
        await access(resolve(dirname(file), target));
      } catch {
        errors.push(path + ' has a broken link to ' + target);
      }
    }
  }
  return docs;
}

function commonRules(docs) {
  const rules = docs.get('AGENTS.md').match(/^## Quy trình chung\n[\s\S]+?(?=^## Thao tác trong )/m)?.[0];
  if (!rules) errors.push('Missing shared agent instructions.');
  return rules;
}

const instructions = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'];
const flows = (await readdir(resolve(root, 'git_doc/flows'))).filter(name => name.endsWith('.md'));
const be = await readDocs(root, [
  ...instructions, '.claude/rules/project.md', 'README.md', 'git_doc/README.md',
  'git_doc/PROJECT_GUIDE.md', 'git_doc/USE_CASES.md', 'git_doc/MODEL_MAP.md',
  ...flows.map(name => 'git_doc/flows/' + name),
]);
if (new Set(instructions.map(path => be.get(path))).size !== 1) {
  errors.push('Backend AGENTS.md, CLAUDE.md and GEMINI.md must be identical.');
}
const rules = commonRules(be);
const modelMap = be.get('git_doc/MODEL_MAP.md');
const mapped = [...modelMap.matchAll(/^\| \x60([a-z_0-9]+)\x60 \|/gm)].map(m => m[1]);
if (mapped.length !== newCollections.length || newCollections.some(name => !mapped.includes(name))) {
  errors.push('MODEL_MAP.md must cover each registered collection exactly once.');
}

const cases = be.get('git_doc/USE_CASES.md');
const ids = [...cases.matchAll(/^\| (UC-\d+) \|/gm)].map(m => m[1]);
const unique = new Set(ids);
if (!ids.length || unique.size !== ids.length) errors.push('Missing or duplicate UC identifiers.');
for (const id of new Set(PERMISSION_CATALOGUE.flatMap(p => p.uc))) {
  if (!unique.has(id)) errors.push('Missing permission reference in USE_CASES.md: ' + id);
}
const index = be.get('git_doc/README.md');
// Figure numbers are separate from the file names. Figures 4a and 4b share steps 5–10.
const mainFlows = new Map([
  ['09-ban-hang.md', ['1', 12]],
  ['13-kiem-ke.md', ['2', 8]],
  ['08-chuyen-vi-tri.md', ['3', 2]],
  ['04-mua-hang.md', ['4a và 4b', 10]],
  ['10-khach-tra.md', ['5', 5]],
  ['11-tra-nha-cung-cap.md', ['6', 6]],
]);
for (const name of mainFlows.keys()) {
  if (!flows.includes(name)) errors.push('Missing main process: ' + name);
}
for (const name of flows) {
  const target = '(flows/' + name + ')';
  if (!index.includes(target) || !cases.includes(target)) errors.push('Unindexed flow: ' + name);
  const body = be.get('git_doc/flows/' + name);
  const main = mainFlows.get(name);
  const heading = main ? 'Luồng chính' : 'Cách xử lý';
  if (main) {
    const [figure, count] = main;
    if (!body.includes('· Hình ' + figure + ' ·') || !body.includes('/edit#heading=')) {
      errors.push(name + ' missing source diagram ' + figure);
    }
    const flow = body.split('## Quy tắc nghiệp vụ')[0];
    const steps = [...flow.matchAll(/^\| (\d+)\. /gm)].map(match => Number(match[1]));
    if (steps.length !== count || steps.some((step, i) => step !== i + 1)) {
      errors.push(name + ' expected numbered steps 1–' + count + ' in diagram order.');
    }
  }
  for (const section of [heading, 'Quy tắc nghiệp vụ', 'Tác động tồn kho', 'Đối chiếu với ứng dụng']) {
    if (!body.includes('## ' + section + '\n')) errors.push(name + ' missing section ' + section);
  }
}

const args = process.argv.slice(2);
if (args.length) {
  if (args.length !== 2 || args[0] !== '--frontend') throw new Error('Usage: npm run docs:check -- --frontend <path>');
  const frontend = resolve(args[1]);
  const fe = await readDocs(frontend, [
    'AGENTS.md', 'CLAUDE.md', '.claude/rules/project.md', 'README.md', 'DESIGN.md', 'docs/SCREENS.md',
  ]);
  if (commonRules(fe) !== rules || fe.get('.claude/rules/project.md') !== be.get('.claude/rules/project.md')
    || fe.get('CLAUDE.md').trim() !== '@AGENTS.md') {
    errors.push('Frontend and backend agent instructions are inconsistent.');
  }
  const source = await readFile(resolve(frontend, 'src/app/routes.config.ts'), 'utf8');
  const routes = new Set([...source.matchAll(/\bpath:\s*['"]([^'"]+)['"]/g)].map(m => m[1]));
  for (const [path, body] of [...be, ...fe]) {
    if (path !== 'docs/SCREENS.md' && !path.startsWith('git_doc/flows/')) continue;
    for (const [, route] of body.matchAll(/\x60(\/[^\x60\s]*)\x60/g)) {
      if (!routes.has(route)) errors.push(path + ' references unknown FE route ' + route);
    }
  }
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log('Documentation OK' + (args.length ? ' (BE + FE)' : ' (BE)') + ': ' +
    mainFlows.size + ' main processes, ' + (flows.length - mainFlows.size) + ' supporting topics, ' + unique.size + ' UCs, ' + mapped.length + ' collections, ' + links + ' local links.');
}
