import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ExternalSourceMetadata,
  ProductMatchCandidate,
  ProductSourceConflict,
} from '../types/externalProduct.js';

type ConflictField = 'product_name' | 'brand' | 'ingredient_text';

interface ExistingEvidenceRecord {
  product_id: string;
  product_version_id: string | null;
  data_source_id: string;
  original_product_name: string | null;
  original_brand: string | null;
  original_ingredient_text: string | null;
  source_url: string | null;
  retrieved_at: string;
}

interface ExistingSourceRecord {
  id: string;
  code: string;
  name: string;
}

function normalized(value: string | null | undefined): string | null {
  return value?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US') || null;
}

export async function detectProductSourceConflicts(
  client: SupabaseClient,
  source: ExternalSourceMetadata,
  productCandidates: ProductMatchCandidate[],
  observation: {
    productName: string | null;
    brand: string | null;
    ingredientText: string | null;
  },
): Promise<ProductSourceConflict[]> {
  const productIds = [...new Set(productCandidates.map((candidate) => candidate.productId))];
  if (!productIds.length) return [];

  const { data: evidenceData, error: evidenceError } = await client
    .from('evidence_records')
    .select(
      'product_id, product_version_id, data_source_id, original_product_name, original_brand, original_ingredient_text, source_url, retrieved_at',
    )
    .in('product_id', productIds)
    .order('retrieved_at', { ascending: false })
    .limit(500);
  if (evidenceError) throw evidenceError;
  const evidence = (evidenceData ?? []) as ExistingEvidenceRecord[];
  const sourceIds = [...new Set(evidence.map((record) => record.data_source_id))];
  if (!sourceIds.length) return [];

  const { data: sourceData, error: sourceError } = await client
    .from('data_sources')
    .select('id, code, name')
    .in('id', sourceIds);
  if (sourceError) throw sourceError;
  const sourcesById = new Map(
    ((sourceData ?? []) as ExistingSourceRecord[]).map((record) => [record.id, record]),
  );
  const conflicts: ProductSourceConflict[] = [];
  const seen = new Set<string>();

  for (const candidate of productCandidates) {
    for (const record of evidence) {
      if (
        record.product_id !== candidate.productId ||
        (candidate.versionId
          ? record.product_version_id !== candidate.versionId
          : record.product_version_id !== null)
      ) {
        continue;
      }
      const existingSource = sourcesById.get(record.data_source_id);
      if (!existingSource || existingSource.code === source.code) continue;

      const fields: Array<[ConflictField, string | null, string | null]> = [
        ['product_name', observation.productName, record.original_product_name],
        ['brand', observation.brand, record.original_brand],
      ];
      if (candidate.versionId) {
        fields.push([
          'ingredient_text',
          observation.ingredientText,
          record.original_ingredient_text,
        ]);
      }

      for (const [field, observedValue, existingValue] of fields) {
        if (!observedValue || !existingValue || normalized(observedValue) === normalized(existingValue)) {
          continue;
        }
        const key = `${candidate.productId}:${candidate.versionId ?? ''}:${existingSource.id}:${field}`;
        if (seen.has(key)) continue;
        seen.add(key);
        conflicts.push({
          productId: candidate.productId,
          productVersionId: candidate.versionId,
          field,
          existingSourceCode: existingSource.code,
          existingSourceName: existingSource.name,
          existingSourceUrl: record.source_url,
          existingRetrievedAt: record.retrieved_at,
        });
      }
    }
  }

  return conflicts;
}
