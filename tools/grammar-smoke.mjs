import Parser from 'tree-sitter';
import CSharp from 'tree-sitter-c-sharp';
import TSLangs from 'tree-sitter-typescript';

const cases = [
  ['c-sharp', CSharp, 'public enum E { A = 0 }', 'enum_declaration'],
  ['typescript', TSLangs.typescript, 'class C { m() {} }', 'class_declaration'],
];

let bad = 0;
for (const [name, lang, src, expected] of cases) {
  const p = new Parser();
  p.setLanguage(lang);
  const s = p.parse(src).rootNode.toString();
  const ok = s.includes(expected) && !s.includes('ERROR');
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}`);

  if (!ok) {
    console.log(s); bad++;
  }
}

process.exitCode = bad ? 1 : 0;
