export function isValidBarcode(barcode: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(barcode)) return false;
  if (barcode.length === 8) {
    const upcECheck =
      (barcode[0] === '0' || barcode[0] === '1') && hasValidCheckDigit(expandUpcE(barcode));
    return hasValidCheckDigit(barcode) || upcECheck;
  }
  return hasValidCheckDigit(barcode);
}

function hasValidCheckDigit(barcode: string): boolean {
  const digits = [...barcode].map(Number);
  const checkDigit = digits.pop();
  if (checkDigit === undefined) return false;
  const weightedSum = digits
    .reverse()
    .reduce((sum, digit, index) => sum + digit * (index % 2 === 0 ? 3 : 1), 0);
  return (10 - (weightedSum % 10)) % 10 === checkDigit;
}

function expandUpcE(barcode: string): string {
  const [numberSystem, first, second, third, fourth, fifth, sixth, checkDigit] = barcode;
  let manufacturer: string;
  let product: string;
  if (Number(sixth) <= 2) {
    manufacturer = `${first}${second}${sixth}00`;
    product = `00${third}${fourth}${fifth}`;
  } else if (sixth === '3') {
    manufacturer = `${first}${second}${third}00`;
    product = `000${fourth}${fifth}`;
  } else if (sixth === '4') {
    manufacturer = `${first}${second}${third}${fourth}0`;
    product = `0000${fifth}`;
  } else {
    manufacturer = `${first}${second}${third}${fourth}${fifth}`;
    product = `0000${sixth}`;
  }
  return `${numberSystem}${manufacturer}${product}${checkDigit}`;
}
