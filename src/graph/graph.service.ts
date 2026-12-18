import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import postgres from 'postgres';
import { SQL } from '../database/database.module.js';
import { NodeKind } from '../indexing/drafts.js';

/**
 * A graph node reached from a seed, with its shortest distance from that seed.
 *
 * `depth` is the minimum number of edges traversed, so a node reachable by several
 * paths is reported once at its closest distance.
 */
export type AffectedNode = {
  kind: string;
  key: string;
  name: string;
  file: string | null;
  line: number | null;
  depth: number;
};

/**
 * A property whose type or format changed between two runs.
 *
 * `before`/`after` carry the OpenAPI type, `formatBefore`/`formatAfter` the format.
 * Both pairs matter: `int32` → `int64` keeps the type `integer` and changes only the
 * format, so a diff rendered from types alone would read "integer to integer".
 */
export type PropChange = {
  name: string;
  before: string | null;
  after: string | null;
  formatBefore: string | null;
  formatAfter: string | null;
};

/**
 * Differences for one schema between two index runs.
 *
 * `change` describes the schema itself; `typeChange` is set when only its type moved.
 * The property arrays are independent: `requiredAdded` is NOT a subset of `added`,
 * because an existing property can become required without being added.
 */
export type SchemaDiff = {
  key: string;
  change: 'added' | 'removed' | 'changed';
  added: string[];
  removed: string[];
  changed: PropChange[];
  requiredAdded: string[];
  requiredRemoved: string[];
  membersAdded: string[];
  membersRemoved: string[];
  typeChange?: {
    before: string | null;
    after: string | null;
  };
};

export type Seed = {
  kind: NodeKind;
  key: string;
};

@Injectable()
export class GraphService {
  /**
   * @param sql - Postgres client injected via the SQL token.
   */
  constructor(@Inject(SQL) private readonly sql: postgres.Sql) { }

  /**
   * Returns the most recent index run.
   *
   * Used as the default head when a caller does not name one. Assumes at least one run
   * exists; on an empty database the destructured row is undefined and access throws.
   *
   * @returns Identifier of the newest run.
   * @throws TypeError if no run has been indexed yet.
   */
  async latestRunId(): Promise<number> {
    const [row] = await this.sql<{ id: number }[]>`
      select id
      from index_runs
      order by id desc
      limit 1
    `;

    if (!row) {
      throw new NotFoundException('No index run exists yet');
    }

    return Number(row.id);
  }

  /**
   * Collects every node that depends on the given seeds, up to a bounded distance.
   *
   * Traversal follows **incoming** edges (`e.to_node` is already affected, `e.from_node`
   * is added), so the result is the set of consumers of a seed, not its dependencies.
   * That is the direction impact analysis needs: changing a schema affects the endpoints
   * and schemas that reference it.
   *
   * The recursive term uses `union`, not `union all`, so a node is visited once and
   * cycles terminate. `maxDepth` bounds the walk independently of cycle detection.
   *
   * @param runId - Index run whose graph is traversed; edges and nodes must share it.
   * @param seeds - Starting nodes, matched on both key and `kind:key` so that a schema
   * and an endpoint sharing a name are not conflated.
   * @param maxDepth - Maximum edge distance from a seed; defaults to 6.
   * @returns Affected nodes with their minimum depth, ordered by depth then kind and key.
   * Empty array when no seeds are given.
   */
  async findAffected(runId: number, seeds: Seed[], maxDepth = 6): Promise<AffectedNode[]> {
    if (!seeds.length) {
      return [];
    }

    const keys = seeds.map((s) => s.key);
    const ids = seeds.map((s) => `${s.kind}:${s.key}`);

    return this.sql<AffectedNode[]>`
      with recursive affected as (
        select n.id, 0 as depth
        from nodes n
        where n.run_id = ${runId}
          and n.key = any(${keys})
          and (n.kind || ':' || n.key) = any(${ids})
        union
        select e.from_node, a.depth + 1
        from affected a
        join edges e on e.to_node = a.id and e.run_id = ${runId}
        where a.depth < ${maxDepth}
      )
      select n.kind, n.key, n.name, n.file, n.line, min(a.depth) as depth
      from affected a
      join nodes n on n.id = a.id
      group by n.kind, n.key, n.name, n.file, n.line
      order by depth, n.kind, n.key
    `;
  }

  /**
   * Diffs every schema between two index runs.
   *
   * Four independent comparisons are merged per schema: properties (added, removed,
   * retyped), the schema's own presence and type, the `required` list, and enum members.
   * They are independent on purpose - a property can become required without being
   * added, and an enum can lose a member without any property changing.
   *
   * A schema appearing in only one run yields all of its properties as added or removed.
   * Callers rendering per-property statements should collapse schema-level additions and
   * removals into one statement, or a new DTO will produce one claim per field.
   *
   * @param runA - Baseline run.
   * @param runB - Head run.
   * @returns One entry per schema that differs in any of the four comparisons; schemas
   * identical in all of them are absent.
   */
  async diffSchemas(runA: number, runB: number): Promise<SchemaDiff[]> {
    const propRows = await this.sql<{
      schema: string;
      prop: string;
      change: 'added' | 'removed' | 'changed';
      before: string | null;
      after: string | null;
      formatBefore: string | null;
      formatAfter: string | null;
    }[]>`
    with a as (
      select n.key as schema, p->>'name' as prop, p->>'type' as type, p->>'format' as format
      from nodes n
      cross join lateral jsonb_array_elements(coalesce(n.meta->'props', '[]'::jsonb)) as p
      where n.run_id = ${runA} and n.kind = 'schema'
      ), b as (
        select n.key as schema, p->>'name' as prop, p->>'type' as type, p->>'format' as format
        from nodes n
        cross join lateral jsonb_array_elements(coalesce(n.meta->'props', '[]'::jsonb)) as p
        where n.run_id = ${runB} and n.kind = 'schema'
      )
      select coalesce(a.schema, b.schema) as schema,
             coalesce(a.prop, b.prop)     as prop,
             case when a.prop is null then 'added'
                  when b.prop is null then 'removed'
                  else 'changed' end      as change,
             a.type                       as before,
             b.type                       as after,
             a.format                     as "formatBefore",
             b.format                     as "formatAfter"
      from a
      full outer join b on a.schema = b.schema and a.prop = b.prop
      where a.prop is null or b.prop is null
         or a.type is distinct from b.type
         or a.format is distinct from b.format
      order by 1, 2
    `;

    const schemaRows = await this.sql<{
      key: string;
      change: 'added' | 'removed' | 'type_changed';
      before: string | null;
      after: string | null;
    }[]>`
    with a as (
      select key, meta->>'type' as type
      from nodes
      where run_id = ${runA} and kind = 'schema'
      ), b as (
        select key, meta->>'type' as type
        from nodes
        where run_id = ${runB} and kind = 'schema'
      )
      select coalesce(a.key, b.key) as key,
             case when a.key is null then 'added'
                  when b.key is null then 'removed'
                  else 'type_changed' end as change,
             a.type as before,
             b.type as after
      from a full outer join b on a.key = b.key
      where a.key is null or b.key is null or a.type is distinct from b.type
    `;

    const bySchema = new Map<string, SchemaDiff>();
    const ensure = (key: string) => {
      let d = bySchema.get(key);

      if (!d) {
        d = {
          key,
          change: 'changed',
          added: [],
          removed: [],
          changed: [],
          requiredAdded: [],
          requiredRemoved: [],
          membersAdded: [],
          membersRemoved: []
        };
        bySchema.set(key, d);
      }

      return d;
    };

    for (const r of propRows) {
      const d = ensure(r.schema);

      if (r.change === 'added') {
        d.added.push(r.prop);
      }
      else if (r.change === 'removed') {
        d.removed.push(r.prop);
      }
      else {
        d.changed.push({
          name: r.prop,
          before: r.before,
          after: r.after,
          formatBefore: r.formatBefore,
          formatAfter: r.formatAfter,
        });
      }
    }

    for (const r of schemaRows) {
      const d = ensure(r.key);

      if (r.change === 'type_changed') {
        d.typeChange = { before: r.before, after: r.after };
      }
      else {
        d.change = r.change;
      }
    }

    const requiredRows = await this.diffRequired(runA, runB);

    for (const r of requiredRows) {
      const d = ensure(r.schema);

      if (r.change === 'required_added') {
        d.requiredAdded.push(r.prop);
      }
      else {
        d.requiredRemoved.push(r.prop);
      }
    }

    for (const r of await this.diffEnumMembers(runA, runB)) {
      const d = ensure(r.schema);

      if (r.change === 'member_added') {
        d.membersAdded.push(r.member);
      }
      else {
        d.membersRemoved.push(r.member);
      }
    }

    return [...bySchema.values()];
  }

  /**
   * Diffs endpoint presence between two runs.
   *
   * Only additions and removals are detected; a changed payload type surfaces through
   * {@link diffSchemas} and the graph edges, not here.
   *
   * @param runA - Baseline run.
   * @param runB - Head run.
   * @returns Endpoints present in exactly one run, labelled `added` or `removed`.
   */
  async diffEndpoints(runA: number, runB: number) {
    return this.sql<{ key: string; change: 'added' | 'removed' }[]>`
    with a as (
      select key
      from nodes
      where run_id = ${runA} and kind = 'endpoint'
      ), b as (
        select key
        from nodes
        where run_id = ${runB} and kind = 'endpoint'
      )
      select coalesce(a.key, b.key) as key,
             case when a.key is null then 'added' else 'removed' end as change
      from a
      full outer join b on a.key = b.key
      where a.key is null or b.key is null
    `;
  }

  /**
   * Diffs the `required` lists of every schema.
   *
   * Independent of property presence: an existing property moving from optional to
   * required appears here as `required_added` and nowhere in the property diff. That
   * transition is a tightening and can break consumers that omit the field.
   *
   * @param runA - Baseline run.
   * @param runB - Head run.
   * @returns Per-schema property names whose requiredness changed.
   */
  async diffRequired(runA: number, runB: number) {
    return this.sql<{
      schema: string;
      prop: string;
      change: 'required_added' | 'required_removed'
    }[]>`
    with a as (
      select n.key as schema, r as prop
      from nodes n
      cross join lateral jsonb_array_elements_text(coalesce(n.meta->'required','[]'::jsonb)) as r
      where n.run_id = ${runA} and n.kind = 'schema'
      ), b as (
        select n.key as schema, r as prop
        from nodes n
        cross join lateral jsonb_array_elements_text(coalesce(n.meta->'required','[]'::jsonb)) as r
        where n.run_id = ${runB} and n.kind = 'schema'
      )
      select coalesce(a.schema, b.schema) as schema,
             coalesce(a.prop, b.prop) as prop,
             case when a.prop is null then 'required_added' else 'required_removed' end as change
      from a
      full outer join b on a.schema = b.schema and a.prop = b.prop
      where a.prop is null or b.prop is null
    `;
  }

  /**
   * Diffs enum members of every schema.
   *
   * A removed member can break a consumer that sends or reads it even though no property
   * changed, which is why members are compared separately from properties.
   *
   * @param runA - Baseline run.
   * @param runB - Head run.
   * @returns Per-schema member names added or removed.
   */
  async diffEnumMembers(runA: number, runB: number) {
    return this.sql<{
      schema: string;
      member: string;
      change: 'member_added' | 'member_removed'
    }[]>`
    with a as (
      select n.key as schema, m as member
      from nodes n
      cross join lateral jsonb_array_elements_text(coalesce(n.meta->'members','[]'::jsonb)) as m
      where n.run_id = ${runA} and n.kind = 'schema'
      ), b as (
        select n.key as schema, m as member
        from nodes n
        cross join lateral jsonb_array_elements_text(coalesce(n.meta->'members','[]'::jsonb)) as m
        where n.run_id = ${runB} and n.kind = 'schema'
      )
      select coalesce(a.schema, b.schema) as schema,
             coalesce(a.member, b.member) as member,
             case when a.member is null then 'member_added' else 'member_removed' end as change
      from a
      full outer join b on a.schema = b.schema and a.member = b.member
      where a.member is null or b.member is null
    `;
  }

  /**
   * Resolves run identifiers to their repository and commit.
   *
   * Postgres returns `bigint` as a string, so identifiers are converted before being
   * used as Map keys; without the conversion a numeric lookup would miss.
   *
   * @param ids - Run identifiers to resolve.
   * @returns Map from numeric run id to repository and commit; missing ids are absent.
   */
  async runInfo(ids: number[]): Promise<Map<number, { repo: string; commitSha: string }>> {
    const rows = await this.sql<{ id: string; repo: string; commit_sha: string }[]>`
      select id, repo, commit_sha
      from index_runs
      where id = any(${ids})
    `;

    return new Map(rows.map((r) => [Number(r.id), { repo: r.repo, commitSha: r.commit_sha }]));
  }

  /**
   * Maps changed files to graph seeds so analysis can be scoped to a pull request.
   *
   * Filtering by kind lets a caller ask only for schemas and endpoints, ignoring nodes
   * that cannot start an impact walk.
   *
   * @param runId - Index run whose nodes are searched.
   * @param files - Repository-relative paths from the pull request diff.
   * @param kinds - Node kinds to accept as seeds.
   * @returns Matching seeds; empty array when no files are given.
   */
  async nodesByFiles(runId: number, files: string[], kinds: NodeKind[]): Promise<Seed[]> {
    if (!files.length) {
      return [];
    }

    return this.sql<Seed[]>`
      select kind, key
      from nodes
      where run_id = ${runId} and file = any(${files}) and kind = any(${kinds})
    `;
  }
}
