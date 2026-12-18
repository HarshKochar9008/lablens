// Checks generated YAMLs against the Telegraph Miner Standard field lists (closed sets) from
// anjoman.ai/docs/miners/yaml-config, so a typo can't get a registration rejected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import yaml from 'js-yaml';

const TOP = new Set(['version', 'kind', 'id', 'slug', 'protocol', 'name', 'description', 'base_url', 'input_schema', 'output_schema', 'intent_mapping',
  'polling', 'cache_ttl_sec', 'rate_limit_per_sec', 'circuit_threshold', 'circuit_cooldown_seconds', 'docs', 'limitations', 'errors', 'auth', 'endpoints', 'semantics', 'on_chain']);
const EP = new Set(['path', 'external_path', 'method', 'description', 'intents', 'params', 'endpoint_base_url', 'content_type', 'multipart_fields', 'param_map']);
const SIG = new Set(['confidence_field', 'label_field', 'reason_field']);
const CANONICAL = new Set(['RESEARCH_QUERY_GENERAL', 'ACADEMIC_SEARCH_GENERAL']);

const dir = new URL('../yaml/', import.meta.url);
const files = readdirSync(dir).filter(f => f.endsWith('.yaml'));

test('8 miner YAMLs exist with unique slugs', () => {
  assert.equal(files.length, 8);
  const slugs = files.map(f => yaml.load(readFileSync(new URL(f, dir), 'utf8')).slug);
  assert.equal(new Set(slugs).size, 8);
});

for (const f of files) {
  test(`schema: ${f}`, () => {
    const y = yaml.load(readFileSync(new URL(f, dir), 'utf8'));
    for (const k of Object.keys(y)) assert.ok(TOP.has(k), `top-level key ${k} not allowed`);
    for (const k of ['version', 'kind', 'slug', 'name', 'base_url']) assert.ok(y[k], `missing ${k}`);
    assert.equal(y.version, '1');
    assert.match(y.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.match(y.slug, /[a-z]/);
    assert.match(y.base_url, /^https?:\/\//);
    const declared = y.semantics.supported_intents;
    assert.ok(declared.length >= 1);
    for (const i of declared) assert.ok(CANONICAL.has(i), `${i} is not a known canonical intent`);
    for (const k of Object.keys(y.semantics.signal_mapping)) assert.ok(SIG.has(k));
    let withIntents = 0;
    for (const e of y.endpoints) {
      for (const k of Object.keys(e)) assert.ok(EP.has(k), `endpoint key ${k} not allowed`);
      assert.ok(e.description, 'endpoint needs description');
      if (e.intents) { withIntents++; for (const i of e.intents) assert.ok(declared.includes(i), `endpoint intent ${i} not in supported_intents`); }
      for (const loc of Object.values(e.params || {})) for (const grp of Object.values(loc)) for (const p of grp) {
        assert.ok(p.name && p.type && p.intents, 'param needs name, type, intents');
      }
    }
    assert.ok(withIntents >= 1);
    if (y.intent_mapping) {
      for (const [intent, m] of Object.entries(y.intent_mapping)) {
        assert.ok(declared.includes(intent));
        assert.ok(y.endpoints.some(e => e.path === m.endpoint), 'mapping endpoint must be declared');
        for (const o of Object.values(m.output)) assert.ok(o.path);
      }
    }
  });
}
