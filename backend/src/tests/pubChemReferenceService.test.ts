import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { lookupAndPersistPubChemReferences } from '../services/pubChemReferenceService.js';

function createCachedClient() {
  const cachedRecord = {
    ingredient_id: 'niacinamide-id',
    source_ingredient_name: 'Niacinamide',
    source_url: 'https://pubchem.ncbi.nlm.nih.gov/compound/936',
    retrieved_at: new Date().toISOString(),
    original_record: {
      pugRest: {
        PropertyTable: {
          Properties: [{
            CID: 936,
            Title: 'Niacinamide',
            IUPACName: 'pyridine-3-carboxamide',
            MolecularFormula: 'C6H6N2O',
          }],
        },
      },
      pugView: null,
    },
  };
  const rpcCalls: string[] = [];
  const client = {
    from(table: string) {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        in() {
          return this;
        },
        order() {
          return this;
        },
        maybeSingle: async () => ({ data: { id: 'pubchem-source-id' }, error: null }),
        then(
          resolve: (value: { data: unknown[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) {
          const data = table === 'ingredient_reference_records' ? [cachedRecord] : [];
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
    },
    async rpc(name: string) {
      rpcCalls.push(name);
      return { data: null, error: null };
    },
  } as unknown as SupabaseClient;

  return { client, rpcCalls };
}

test('PubChem enrichment reuses cached Niacinamide references and deduplicates repeated inputs', async () => {
  const { client, rpcCalls } = createCachedClient();
  const ingredient = {
    ingredientId: 'niacinamide-id',
    ingredientName: 'Niacinamide',
  };

  const first = await lookupAndPersistPubChemReferences(
    client,
    'verified-user-id',
    [ingredient, ingredient],
  );
  const second = await lookupAndPersistPubChemReferences(
    client,
    'verified-user-id',
    [ingredient],
  );

  assert.equal(first.length, 1);
  assert.equal(first[0].cid, 936);
  assert.equal(first[0].cacheHit, true);
  assert.equal(second.length, 1);
  assert.equal(second[0].cid, 936);
  assert.equal(second[0].cacheHit, true);
  assert.deepEqual(rpcCalls, []);
});
