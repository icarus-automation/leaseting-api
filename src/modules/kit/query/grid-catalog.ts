import { GridGrammar, GridId } from './grid-query.types';
import { billsGrid } from './grids/bills.grid';
import { leasesGrid } from './grids/leases.grid';
import { residentsGrid } from './grids/residents.grid';

const GRIDS: Readonly<Record<GridId, GridGrammar>> = {
  residents: residentsGrid,
  bills: billsGrid,
  leases: leasesGrid,
};

export function gridGrammar(id: GridId): GridGrammar {
  return GRIDS[id];
}
