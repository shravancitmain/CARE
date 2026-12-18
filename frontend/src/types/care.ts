export type CareCategory =
  | 'Skincare'
  | 'Haircare'
  | 'Body care'
  | 'Oral care'
  | 'Personal hygiene';

export const CARE_CATEGORIES: CareCategory[] = [
  'Skincare',
  'Haircare',
  'Body care',
  'Oral care',
  'Personal hygiene',
];

export type ScreenId =
  | 'dashboard'
  | 'add-product'
  | 'my-shelf'
  | 'product-details'
  | 'ingredient-references'
  | 'dataset-imports';

export interface BackendHealth {
  status: 'ok';
  service: string;
  timestamp: string;
}
