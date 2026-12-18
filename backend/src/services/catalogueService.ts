import type { SupabaseClient } from '@supabase/supabase-js';
import type { CareCategory } from '../types/catalogue.js';

export const CATALOGUE_CATEGORIES: CareCategory[] = [
  'Skincare',
  'Haircare',
  'Body care',
  'Oral care',
  'Personal hygiene',
];

export const BARCODE_TYPES = ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'GTIN_14', 'OTHER'] as const;
export type BarcodeType = (typeof BARCODE_TYPES)[number];

export interface ManualProductInput {
  canonical_name: string;
  brand: string | null;
  category: CareCategory;
  barcode: string | null;
  barcode_type: BarcodeType | null;
  version_label: string | null;
  market_region: string | null;
  net_content: string | null;
  original_ingredient_text: string | null;
  ingredient_text_language: string | null;
  source_url: string | null;
}

export interface ManualVersionInput {
  barcode: string | null;
  barcode_type: BarcodeType | null;
  version_label: string | null;
  market_region: string | null;
  net_content: string | null;
  original_ingredient_text: string | null;
  ingredient_text_language: string | null;
  source_url: string | null;
}

export interface ManualBarcodeInput {
  barcode: string;
  barcode_type: BarcodeType | null;
  source_url: string | null;
}

export interface ManualIngredientInput {
  inci_name: string;
  cas_number: string | null;
  ec_number: string | null;
  raw_ingredient_text: string;
  position: number;
  alias_name: string | null;
  language_code: string | null;
  alias_type: string | null;
  source_url: string | null;
}

const INGREDIENT_ALIAS_TYPES = [
  'common_name',
  'inci_variant',
  'synonym',
  'translation',
  'abbreviated',
  'other',
] as const;
type IngredientAliasType = (typeof INGREDIENT_ALIAS_TYPES)[number];

function optionalText(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`${field} must be text.`);
  }

  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new Error(`${field} must be ${maxLength} characters or fewer.`);
  }
  return trimmed || null;
}

function optionalRawText(value: unknown, field: string, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value !== 'string') {
    throw new Error(`${field} must be text.`);
  }
  if (value.length > maxLength) {
    throw new Error(`${field} must be ${maxLength} characters or fewer.`);
  }
  return value.trim() ? value : null;
}

function validateBarcodeType(barcode: string | null, value: unknown): BarcodeType | null {
  if (
    value !== undefined &&
    value !== null &&
    value !== '' &&
    (typeof value !== 'string' || !BARCODE_TYPES.includes(value as BarcodeType))
  ) {
    throw new Error('Choose a valid barcode type.');
  }
  if (value && !barcode) {
    throw new Error('A barcode type requires a barcode.');
  }
  if (!barcode) return null;

  const expectedLength: Partial<Record<BarcodeType, number>> = {
    EAN_13: 13,
    EAN_8: 8,
    UPC_A: 12,
    UPC_E: 8,
    GTIN_14: 14,
  };
  const barcodeType = (value || null) as BarcodeType | null;
  const digits = barcodeType ? expectedLength[barcodeType] : undefined;
  if (digits && !new RegExp(`^\\d{${digits}}$`).test(barcode)) {
    throw new Error(`${barcodeType} must contain ${digits} digits.`);
  }
  return barcodeType;
}

function validateSourceUrl(value: unknown): string | null {
  const sourceUrl = optionalText(value, 'Source URL', 2048);
  if (sourceUrl) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(sourceUrl);
    } catch {
      throw new Error('Source URL must be a valid HTTP or HTTPS URL.');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Source URL must be a valid HTTP or HTTPS URL.');
    }
  }
  return sourceUrl;
}

export function validateManualProductInput(value: unknown): ManualProductInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Product details must be an object.');
  }

  const body = value as Record<string, unknown>;
  const canonicalName = optionalText(body.canonical_name, 'Product name', 250);
  if (!canonicalName) {
    throw new Error('Product name is required.');
  }

  const category = body.category;
  if (typeof category !== 'string' || !CATALOGUE_CATEGORIES.some((item) => item === category)) {
    throw new Error('Choose a valid product category.');
  }

  const barcode = optionalText(body.barcode, 'Barcode', 64);
  if (barcode && barcode.length < 4) {
    throw new Error('Barcode must contain at least 4 characters.');
  }
  const barcodeType = validateBarcodeType(barcode, body.barcode_type);

  return {
    canonical_name: canonicalName,
    brand: optionalText(body.brand, 'Brand', 250),
    category: category as CareCategory,
    barcode,
    barcode_type: barcodeType,
    version_label: optionalText(body.version_label, 'Version label', 250),
    market_region: optionalText(body.market_region, 'Market region', 120),
    net_content: optionalText(body.net_content, 'Net content', 120),
    original_ingredient_text: optionalRawText(
      body.original_ingredient_text,
      'Ingredient text',
      20000,
    ),
    ingredient_text_language: optionalText(body.ingredient_text_language, 'Ingredient language', 32),
    source_url: validateSourceUrl(body.source_url),
  };
}

export function validateManualVersionInput(value: unknown): ManualVersionInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Version details must be an object.');
  }
  const body = value as Record<string, unknown>;
  const barcode = optionalText(body.barcode, 'Barcode', 64);
  if (barcode && barcode.length < 4) {
    throw new Error('Barcode must contain at least 4 characters.');
  }

  const version: ManualVersionInput = {
    barcode,
    barcode_type: validateBarcodeType(barcode, body.barcode_type),
    version_label: optionalText(body.version_label, 'Version label', 250),
    market_region: optionalText(body.market_region, 'Market region', 120),
    net_content: optionalText(body.net_content, 'Net content', 120),
    original_ingredient_text: optionalRawText(
      body.original_ingredient_text,
      'Ingredient text',
      20000,
    ),
    ingredient_text_language: optionalText(body.ingredient_text_language, 'Ingredient language', 32),
    source_url: validateSourceUrl(body.source_url),
  };

  if (
    !version.barcode &&
    !version.version_label &&
    !version.market_region &&
    !version.net_content &&
    !version.original_ingredient_text
  ) {
    throw new Error('Add a version detail, ingredient text, or barcode.');
  }
  return version;
}

export function validateManualBarcodeInput(value: unknown): ManualBarcodeInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Barcode details must be an object.');
  }
  const body = value as Record<string, unknown>;
  const barcode = optionalText(body.barcode, 'Barcode', 64);
  if (!barcode || barcode.length < 4) {
    throw new Error('Barcode must contain between 4 and 64 characters.');
  }

  return {
    barcode,
    barcode_type: validateBarcodeType(barcode, body.barcode_type),
    source_url: validateSourceUrl(body.source_url),
  };
}

export function validateManualIngredientInput(value: unknown): ManualIngredientInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Ingredient details must be an object.');
  }
  const body = value as Record<string, unknown>;
  const inciName = optionalText(body.inci_name, 'INCI name', 250);
  const rawIngredientText = optionalRawText(
    body.raw_ingredient_text,
    'Original ingredient text',
    1000,
  );
  const position = body.position;
  if (!inciName) throw new Error('INCI name is required.');
  if (!rawIngredientText) throw new Error('Original ingredient text is required.');
  if (typeof position !== 'number' || !Number.isInteger(position) || position < 1) {
    throw new Error('Ingredient position must be a positive whole number.');
  }

  const aliasType = body.alias_type;
  if (
    aliasType !== undefined &&
    aliasType !== null &&
    aliasType !== '' &&
    (typeof aliasType !== 'string' ||
      !INGREDIENT_ALIAS_TYPES.includes(aliasType as IngredientAliasType))
  ) {
    throw new Error('Choose a valid ingredient alias type.');
  }

  return {
    inci_name: inciName,
    cas_number: optionalText(body.cas_number, 'CAS number', 64),
    ec_number: optionalText(body.ec_number, 'EC number', 64),
    raw_ingredient_text: rawIngredientText,
    position,
    alias_name: optionalText(body.alias_name, 'Alias', 250),
    language_code: optionalText(body.language_code, 'Language code', 32),
    alias_type: (aliasType || null) as IngredientAliasType | null,
    source_url: validateSourceUrl(body.source_url),
  };
}

export interface BarcodeMapping {
  id: string;
  barcode: string;
  barcode_type: string | null;
  product_id: string;
  product_version_id: string | null;
  is_primary: boolean;
}

export function mapBarcodeMatches(
  mappings: BarcodeMapping[],
  products: Array<Record<string, unknown>>,
  versions: Array<Record<string, unknown>>,
) {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const versionsById = new Map(versions.map((version) => [version.id, version]));

  return mappings.map((mapping) => ({
    ...mapping,
    product: productsById.get(mapping.product_id) ?? null,
    version: mapping.product_version_id
      ? versionsById.get(mapping.product_version_id) ?? null
      : null,
  }));
}

export async function searchCatalogue(
  supabase: SupabaseClient,
  query: string,
): Promise<Array<Record<string, unknown>>> {
  const pattern = `%${query.replace(/[%_]/g, '')}%`;
  const [nameResult, brandResult] = await Promise.all([
    supabase
      .from('products')
      .select('id, canonical_name, brand, category, image_url, verification_status')
      .ilike('canonical_name', pattern)
      .order('canonical_name')
      .limit(50),
    supabase
      .from('products')
      .select('id, canonical_name, brand, category, image_url, verification_status')
      .ilike('brand', pattern)
      .order('canonical_name')
      .limit(50),
  ]);

  if (nameResult.error) throw nameResult.error;
  if (brandResult.error) throw brandResult.error;

  const products = new Map<string, Record<string, unknown>>();
  for (const product of [...(nameResult.data ?? []), ...(brandResult.data ?? [])]) {
    products.set(product.id, product);
  }
  return [...products.values()].sort((left, right) =>
    String(left.canonical_name).localeCompare(String(right.canonical_name)),
  );
}

export async function lookupBarcode(supabase: SupabaseClient, barcode: string) {
  const { data: mappings, error: mappingError } = await supabase
    .from('product_barcodes')
    .select('id, barcode, barcode_type, product_id, product_version_id, is_primary')
    .eq('barcode', barcode)
    .order('created_at');

  if (mappingError) throw mappingError;
  if (!mappings?.length) return [];

  const productIds = [...new Set(mappings.map((mapping) => mapping.product_id))];
  const versionIds = [
    ...new Set(mappings.map((mapping) => mapping.product_version_id).filter(Boolean)),
  ];
  const [productsResult, versionsResult] = await Promise.all([
    supabase
      .from('products')
      .select('id, canonical_name, brand, category, image_url, verification_status')
      .in('id', productIds),
    versionIds.length
      ? supabase
          .from('product_versions')
          .select('id, product_id, version_label, market_region, net_content, verification_status')
          .in('id', versionIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (productsResult.error) throw productsResult.error;
  if (versionsResult.error) throw versionsResult.error;

  return mapBarcodeMatches(
    mappings,
    productsResult.data ?? [],
    versionsResult.data ?? [],
  );
}
