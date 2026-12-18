import { toContractChanges } from '../src/graph/contract-change.js';
import { SchemaDiff } from '../src/graph/graph.service.js';

const base = (over: Partial<SchemaDiff>): SchemaDiff => ({
  key: 'Medicine',
  change: 'changed',
  added: [],
  removed: [],
  changed: [],
  requiredAdded: [],
  requiredRemoved: [],
  membersAdded: [],
  membersRemoved: [],
  ...over
});

describe('toContractChanges', () => {
  it('Skips a schema that was added', () => {
    const r = toContractChanges([base({ change: 'added', added: ['a', 'b'] })], []);
    expect(r.changes).toEqual([]);
    expect(r.skipped[0].schema).toBe('Medicine');
  });

  it('Collapses a removed schema to one statement', () => {
    const r = toContractChanges([base({ change: 'removed', removed: ['a', 'b'] })], []);
    expect(r.changes[0].affected).toEqual(['Medicine']);
    expect(r.changes[0].facts).toBe('Schema Medicine removed.');
  });

  it('Separates a new required property from a new optional one', () => {
    const r = toContractChanges([base({ added: ['opt', 'req'], requiredAdded: ['req'] })], []);
    expect(r.changes[0].facts).toContain("optional property 'opt' added");
    expect(r.changes[0].facts).toContain("required property 'req' added");
  });

  it('Detects an existing property becoming required', () => {
    const r = toContractChanges([base({ requiredAdded: ['count'] })], []);
    expect(r.changes[0].facts).toContain("property 'count' became required (was optional)");
    expect(r.changes[0].affected).toEqual(['count']);
  });

  it('Renders a format-only change without collapsing it to identical types', () => {
    const r = toContractChanges([base({ changed: [{ name: 'count', before: 'integer', after: 'integer', formatBefore: 'int32', formatAfter: 'int64' }] })], []);
    expect(r.changes[0].facts).toContain('integer(int32) to integer(int64)');
  });

  it('Uses the schema key verbatim, without guessing separators', () => {
    const r = toContractChanges([base({ key: 'Medicine.Dto', removed: ['comment'] })], []);
    expect(r.changes[0].schema).toBe('Medicine.Dto');
  });

  it('Keeps producer semantics out of the change facts', () => {
    const r = toContractChanges(
      [base({ removed: ['comment'] })],
      ['The producer rejects unknown columnName.'],
    );
    expect(r.changes[0].standing).toEqual(['The producer rejects unknown columnName.']);
    expect(r.changes[0].facts).not.toContain('The producer rejects unknown columnName.');
  });

  it('Returns empty standing when no semantics are configured', () => {
    const r = toContractChanges([base({ removed: ['comment'] })], []);
    expect(r.changes[0].standing).toEqual([]);
  });
});
