import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ExternalProductResponse,
  ProductMatchCandidate,
  ProductMatchResult,
} from '../types/externalProduct.js';

interface ProductRecord {
  id: string;
  canonical_name: string;
  brand: string | null;
}

interface ProductVersionRecord {
  id: string;
  product_id: string;
  version_label: string | null;
  market_region: string | null;
  net_content: string | null;
  original_ingredient_text: string | null;
}

interface BarcodeRecord {
  product_id: string;
  product_version_id: string | null;
}

function exactPattern(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function normalized(value: string | null | undefined): string | null {
  return value?.trim().toLowerCase() || null;
}

function normalizedIngredientText(value: string | null | undefined): string | null {
  return value?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() || null;
}

export async function matchExternalProduct(
  client: SupabaseClient,
  external: ExternalProductResponse,
  returnedBarcodeMatches: boolean | null,
  barcodeToMatch: string | null = external.requestedBarcode,
): Promise<ProductMatchResult> {
  let barcodeMappings: BarcodeRecord[] = [];
  if (barcodeToMatch) {
    const { data: barcodeData, error: barcodeError } = await client
      .from('product_barcodes')
      .select('product_id, product_version_id')
      .eq('barcode', barcodeToMatch);
    if (barcodeError) throw barcodeError;
    barcodeMappings = (barcodeData ?? []) as BarcodeRecord[];
  }

  const name = external.productName.state === 'present' ? external.productName.value : null;
  let nameProducts: ProductRecord[] = [];
  if (name) {
    const { data, error } = await client
      .from('products')
      .select('id, canonical_name, brand')
      .ilike('canonical_name', exactPattern(name));
    if (error) throw error;
    nameProducts = (data ?? []) as ProductRecord[];
  }

  const productIds = [
    ...new Set([
      ...barcodeMappings.map((mapping) => mapping.product_id),
      ...nameProducts.map((product) => product.id),
    ]),
  ];
  if (!productIds.length) {
    return {
      candidates: [],
      ambiguous: false,
      duplicateProducts: false,
      possibleReformulations: false,
      conflictingBarcodeMappings: returnedBarcodeMatches === false,
    };
  }

  const [{ data: productsData, error: productsError }, { data: versionsData, error: versionsError }] =
    await Promise.all([
      client.from('products').select('id, canonical_name, brand').in('id', productIds),
      client
        .from('product_versions')
          .select(
            'id, product_id, version_label, market_region, net_content, original_ingredient_text',
          )
        .in('product_id', productIds)
        .order('created_at'),
    ]);
  if (productsError) throw productsError;
  if (versionsError) throw versionsError;
  const products = (productsData ?? []) as ProductRecord[];
  const versions = (versionsData ?? []) as ProductVersionRecord[];
  const productsById = new Map(products.map((product) => [product.id, product]));
  const versionsById = new Map(versions.map((version) => [version.id, version]));
  const barcodeProductIds = new Set(barcodeMappings.map((mapping) => mapping.product_id));
  const barcodeVersionIds = new Set(
    barcodeMappings.map((mapping) => mapping.product_version_id).filter(Boolean),
  );
  const candidates: ProductMatchCandidate[] = [];
  const candidateKeys = new Set<string>();

  function addCandidate(product: ProductRecord, version: ProductVersionRecord | null): void {
    const key = `${product.id}:${version?.id ?? ''}`;
    if (candidateKeys.has(key)) return;
    candidateKeys.add(key);
    const exactName = normalized(product.canonical_name) === normalized(name);
    const externalBrand =
      external.brand.state === 'present' ? normalized(external.brand.value) : null;
    const externalCountries =
      external.countries.state === 'present'
        ? (external.countries.value ?? []).map((country) => normalized(country))
        : [];
    const externalQuantity =
      external.quantity.state === 'present' ? normalized(external.quantity.value) : null;
    const externalIngredientText =
      external.ingredientText.state === 'present'
        ? normalizedIngredientText(external.ingredientText.value)
        : null;
    candidates.push({
      productId: product.id,
      productName: product.canonical_name,
      brand: product.brand,
      versionId: version?.id ?? null,
      versionLabel: version?.version_label ?? null,
      marketRegion: version?.market_region ?? null,
      netContent: version?.net_content ?? null,
      exactBarcode:
        barcodeProductIds.has(product.id) &&
        (!version || barcodeVersionIds.has(version.id) || barcodeMappings.some(
          (mapping) => mapping.product_id === product.id && mapping.product_version_id === null,
        )),
      exactName,
      brandConsistent: externalBrand
        ? normalized(product.brand) === externalBrand
        : null,
      marketRegionMatches:
        version?.market_region && externalCountries.length
          ? externalCountries.includes(normalized(version.market_region))
          : null,
      quantityMatches:
        version?.net_content && externalQuantity
          ? normalized(version.net_content) === externalQuantity
          : null,
      ingredientTextMatches:
        version?.original_ingredient_text && externalIngredientText
          ? normalizedIngredientText(version.original_ingredient_text) === externalIngredientText
          : null,
    });
  }

  for (const mapping of barcodeMappings) {
    const product = productsById.get(mapping.product_id);
    if (!product) continue;
    addCandidate(
      product,
      mapping.product_version_id ? versionsById.get(mapping.product_version_id) ?? null : null,
    );
  }

  for (const productId of barcodeProductIds) {
    const product = productsById.get(productId);
    if (!product) continue;
    for (const version of versions) {
      if (version.product_id === productId) addCandidate(product, version);
    }
  }

  for (const product of nameProducts) {
    if (barcodeProductIds.has(product.id)) continue;
    const productVersions = versions.filter((version) => version.product_id === product.id);
    if (productVersions.length) {
      for (const version of productVersions) addCandidate(product, version);
    } else {
      addCandidate(product, null);
    }
  }

  const distinctProductIds = new Set(candidates.map((candidate) => candidate.productId));
  const exactNameAndBrandCandidates = candidates.filter(
    (candidate) =>
      candidate.exactName &&
      (external.brand.state !== 'present' ||
        normalized(candidate.brand) === normalized(external.brand.value)),
  );
  const inconsistentBarcodeMapping = candidates.some(
    (candidate) =>
      candidate.exactBarcode &&
      ((name !== null && !candidate.exactName) ||
        (candidate.brandConsistent !== null && !candidate.brandConsistent)),
  );
  const relevantVersionCounts = new Map<string, number>();
  for (const version of versions) {
    relevantVersionCounts.set(
      version.product_id,
      (relevantVersionCounts.get(version.product_id) ?? 0) + 1,
    );
  }
  const possibleReformulations =
    [...relevantVersionCounts.values()].some((count) => count > 1) ||
    candidates.some((candidate) => candidate.ingredientTextMatches === false);

  return {
    candidates,
    ambiguous: candidates.length > 1 || distinctProductIds.size > 1,
    duplicateProducts: new Set(exactNameAndBrandCandidates.map((item) => item.productId)).size > 1,
    possibleReformulations,
    conflictingBarcodeMappings:
      distinctProductIds.size > 1 || inconsistentBarcodeMapping || returnedBarcodeMatches === false,
  };
}
