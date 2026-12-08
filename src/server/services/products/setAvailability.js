// A set is only sellable while every component product is active: checkout
// rejects a set selection whose component has isActive === false
// (orderPreparation.assertProductOnSale), so the storefront hides such sets.

/** True when a populated set has a component product that is deactivated. */
export function hasInactiveComponent(set) {
  return (set?.products || []).some((entry) => entry?.product?.isActive === false);
}

/** Sets the storefront may show: visible sets with no deactivated component. */
export function filterSellableSets(sets = []) {
  return (sets || []).filter((set) => set && !hasInactiveComponent(set));
}
