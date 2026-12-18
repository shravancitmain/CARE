import type { IngredientReferenceConnector } from '../../types/ingredientReference.js';
import { cirConnector } from './cir.js';
import { cosmeticsInfoConnector } from './cosmeticsInfo.js';
import { cosingConnector } from './cosing.js';
import { inkeeDecoderConnector } from './inkeeDecoder.js';

const connectors: IngredientReferenceConnector[] = [
  cosingConnector,
  cirConnector,
  cosmeticsInfoConnector,
  inkeeDecoderConnector,
];

export function listIngredientReferenceSources() {
  return connectors.map((connector) => connector.source);
}

export function getIngredientReferenceSource(code: string) {
  return connectors.find((connector) => connector.source.code === code)?.source ?? null;
}
