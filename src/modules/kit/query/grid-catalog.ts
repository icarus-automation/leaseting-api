import { GridGrammar, GridId } from './grid-query.types';
import { billsGrid } from './grids/bills.grid';
import { leasesGrid } from './grids/leases.grid';
import { tenantsGrid } from './grids/tenants.grid';

const GRIDS: Readonly<Record<GridId, GridGrammar>> = {
  tenants: tenantsGrid,
  bills: billsGrid,
  leases: leasesGrid,
};

export function gridGrammar(id: GridId): GridGrammar {
  return GRIDS[id];
}
