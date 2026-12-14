import { readFile } from 'node:fs/promises';

const RUN = Number(process.argv[2]);
const Q = process.argv[3];

const truthMap = JSON.parse(await readFile('tools/retrieval-truth.json', 'utf8'));
const truth = truthMap[Q];

if (!truth) {
  console.error(`No ground truth for "${Q}". Add it to tools/retrieval-truth.json.`);
  console.error('Measuring against another query\'s truth produces meaningless numbers.');
  process.exit(1);
}

const res = await fetch(`http://localhost:3000/retrieval/context?run=${RUN}&q=${Q}`);
const payload = await res.json();
const chunks = payload.chunks;

console.log(`chars=${payload.chars} dropped=${payload.dropped.length}`);

const covers = (c, f, l) => c.path.endsWith(f) && c.startLine <= l && l <= c.endLine;
const total = truth.reduce((s, [, ls]) => s + ls.length, 0);

for (const k of [5, 10, 20]) {
  const top = chunks.slice(0, k);
  const hit = top.filter((c) => truth.some(([f, ls]) => ls.some((l) => covers(c, f, l)))).length;
  const covered = truth.reduce((s, [f, ls]) => s + ls.filter((l) => top.some((c) => covers(c, f, l))).length, 0);
  console.log(`k=${String(k).padStart(2)}  precision ${(hit / top.length).toFixed(3)}  recall ${(covered / total).toFixed(3)}  (${hit}/${top.length} chunks, ${covered}/${total} lines)`);
}

console.log('\nmissed at k=20:');

for (const [f, ls] of truth) {
  const miss = ls.filter((l) => !chunks.slice(0, 20).some((c) => covers(c, f, l)));

  if (miss.length) {
    console.log(`  ${f}: ${miss.join(', ')}`);
  }
}
