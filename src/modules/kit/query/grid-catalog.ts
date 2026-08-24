import { GRID_IDS, GridGrammar, GridId } from './grid-query.types';
import { billsGrid } from './grids/bills.grid';
import { leasesGrid } from './grids/leases.grid';
import { tenantsGrid } from './grids/tenants.grid';

/** Every grid that accepts a sentence, keyed by the id the client sends. */
const GRIDS: Readonly<Record<GridId, GridGrammar>> = {
  tenants: tenantsGrid,
  bills: billsGrid,
  leases: leasesGrid,
};

export function gridGrammar(id: GridId): GridGrammar {
  return GRIDS[id];
}

export function allGridIds(): readonly GridId[] {
  return GRID_IDS;
}
