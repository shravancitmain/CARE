import { isValidBarcode } from './barcodeValidation.js';
import type {
  ExternalProductResponse,
  ExternalValidationIssue,
  ExternalValidationResult,
} from '../types/externalProduct.js';

export function validateExternalProduct(
  requestedBarcode: string,
  product: ExternalProductResponse,
): ExternalValidationResult {
  const issues: ExternalValidationIssue[] = [];
  const barcodeValid = isValidBarcode(requestedBarcode);
  const returnedBarcode =
    product.returnedBarcode.state === 'present' ? product.returnedBarcode.value : null;
  const barcodeMatches = returnedBarcode ? returnedBarcode === requestedBarcode : null;

  if (!barcodeValid) {
    issues.push({ field: 'requestedBarcode', state: 'malformed', code: 'INVALID_BARCODE' });
  }
  if (!product.productFound) {
    issues.push({ field: 'product', state: 'absent', code: 'PRODUCT_NOT_FOUND' });
  }
  if (product.productFound && product.productName.state !== 'present') {
    issues.push({
      field: 'productName',
      state: product.productName.state,
      code: 'PRODUCT_NAME_UNAVAILABLE',
    });
  }
  if (product.returnedBarcode.state === 'malformed') {
    issues.push({
      field: 'returnedBarcode',
      state: 'malformed',
      code: 'RETURNED_BARCODE_MALFORMED',
    });
  } else if (product.productFound && product.returnedBarcode.state !== 'present') {
    issues.push({
      field: 'returnedBarcode',
      state: product.returnedBarcode.state,
      code: 'RETURNED_BARCODE_UNAVAILABLE',
    });
  } else if (barcodeMatches === false) {
    issues.push({
      field: 'returnedBarcode',
      state: 'present',
      code: 'BARCODE_MISMATCH',
    });
  }

  for (const [fieldName, value] of [
    ['brand', product.brand],
    ['ingredientText', product.ingredientText],
    ['quantity', product.quantity],
    ['packaging', product.packaging],
    ['categories', product.categories],
    ['countries', product.countries],
    ['externalRecordId', product.externalRecordId],
  ] as const) {
    if (value.state === 'malformed') {
      issues.push({
        field: fieldName,
        state: 'malformed',
        code: `${fieldName.toUpperCase()}_MALFORMED`,
      });
    }
  }

  return {
    valid:
      barcodeValid &&
      product.source.code === 'open_beauty_facts' &&
      (!product.productFound ||
        (product.productName.state === 'present' && barcodeMatches === true)),
    barcodeValid,
    barcodeMatches,
    issues,
  };
}
