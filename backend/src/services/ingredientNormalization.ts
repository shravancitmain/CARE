import type { SupabaseClient } from '@supabase/supabase-js';
import type { NormalizedExternalIngredient } from '../types/externalProduct.js';

const MAX_INGREDIENT_MATCH_TOKENS = 500;

export interface IngredientNameRecord {
  id: string;
  inci_name: string;
  normalized_name: string;
}

export interface IngredientAliasRecord {
  ingredient_id: string;
  alias_name: string;
  normalized_alias: string;
}

export interface IngredientLookup {
  ingredients: IngredientNameRecord[];
  aliases: IngredientAliasRecord[];
}

export function normalizeIngredientName(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('en-US')
    .replace(/^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu, '')
    .trim();
}

function ingredientNameCandidates(tokens: string[]): string[] {
  return [
    ...new Set(
      tokens.flatMap((token) => [
        token.normalize('NFKC').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase(),
        normalizeIngredientName(token),
      ]),
    ),
  ].filter(Boolean);
}

export function splitIngredientText(text: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let depth = 0;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '(' || character === '[') depth += 1;
    if (character === ')' || character === ']') depth = Math.max(0, depth - 1);
    if ((character === ',' || character === '\n' || character === '\r') && depth === 0) {
      const token = text.slice(start, index).trim();
      if (token) tokens.push(token);
      start = index + 1;
    }
  }

  const finalToken = text.slice(start).trim();
  if (finalToken) tokens.push(finalToken);
  return tokens;
}

export async function loadIngredientLookup(
  client: SupabaseClient,
  tokens: string[],
): Promise<IngredientLookup> {
  const normalizedTokens = ingredientNameCandidates(tokens);
  if (!normalizedTokens.length) return { ingredients: [], aliases: [] };

  const [ingredientsResult, aliasesResult] = await Promise.all([
    client
      .from('ingredients')
      .select('id, inci_name, normalized_name')
      .in('normalized_name', normalizedTokens),
    client
      .from('ingredient_aliases')
      .select('ingredient_id, alias_name, normalized_alias')
      .in('normalized_alias', normalizedTokens),
  ]);
  if (ingredientsResult.error) throw ingredientsResult.error;
  if (aliasesResult.error) throw aliasesResult.error;
  return {
    ingredients: (ingredientsResult.data ?? []) as IngredientNameRecord[],
    aliases: (aliasesResult.data ?? []) as IngredientAliasRecord[],
  };
}

export function normalizeIngredientTokens(
  tokens: string[],
  lookup: IngredientLookup,
): NormalizedExternalIngredient[] {
  const ingredientsByName = new Map(
    lookup.ingredients.map((ingredient) => [
      normalizeIngredientName(ingredient.inci_name),
      ingredient,
    ]),
  );
  const aliasesByName = new Map<string, Set<string>>();
  for (const alias of lookup.aliases) {
    const aliasName = normalizeIngredientName(alias.alias_name);
    const current = aliasesByName.get(aliasName) ?? new Set<string>();
    current.add(alias.ingredient_id);
    aliasesByName.set(aliasName, current);
  }
  const ingredientById = new Map(lookup.ingredients.map((ingredient) => [ingredient.id, ingredient]));

  return tokens.map((rawText, index) => {
    const normalized = normalizeIngredientName(rawText);
    const canonical = ingredientsByName.get(normalized);
    const aliasTargets = aliasesByName.get(normalized);
    const allTargets = new Set([
      ...(canonical ? [canonical.id] : []),
      ...(aliasTargets ?? []),
    ]);
    if (allTargets.size > 1) {
      return {
        position: index + 1,
        rawText,
        canonicalIngredientId: null,
        canonicalName: null,
        matchStatus: 'ambiguous' as const,
        verification: 'unverified' as const,
      };
    }
    if (canonical) {
      return {
        position: index + 1,
        rawText,
        canonicalIngredientId: canonical.id,
        canonicalName: canonical.inci_name,
        matchStatus: 'exact_inci' as const,
        verification: 'unverified' as const,
      };
    }

    if (aliasTargets?.size === 1) {
      const target = ingredientById.get([...aliasTargets][0]);
      if (target) {
        return {
          position: index + 1,
          rawText,
          canonicalIngredientId: target.id,
          canonicalName: target.inci_name,
          matchStatus: 'alias_matched' as const,
          verification: 'unverified' as const,
        };
      }
    }

    return {
      position: index + 1,
      rawText,
      canonicalIngredientId: null,
      canonicalName: null,
      matchStatus: aliasTargets && aliasTargets.size > 1 ? ('ambiguous' as const) : ('unmatched' as const),
      verification: 'unverified' as const,
    };
  });
}

export async function normalizeExternalIngredients(
  client: SupabaseClient,
  originalText: string | null,
): Promise<NormalizedExternalIngredient[]> {
  if (!originalText) return [];
  const tokens = splitIngredientText(originalText);
  const lookup = await loadIngredientLookup(
    client,
    tokens.slice(0, MAX_INGREDIENT_MATCH_TOKENS),
  );
  return normalizeIngredientTokens(tokens, lookup);
}
