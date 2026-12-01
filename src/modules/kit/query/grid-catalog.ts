import { GridGrammar, GridId } from './grid-query.types';
import { auditEventsGrid } from './grids/audit-events.grid';
import { billsGrid } from './grids/bills.grid';
import { leasesGrid } from './grids/leases.grid';
import { maintenanceRequestsGrid } from './grids/maintenance-requests.grid';
import { paymentSubmissionsGrid } from './grids/payment-submissions.grid';
import { residentsGrid } from './grids/residents.grid';
import { soaGrid } from './grids/soa.grid';

const GRIDS: Readonly<Record<GridId, GridGrammar>> = {
  residents: residentsGrid,
  bills: billsGrid,
  leases: leasesGrid,
  soa: soaGrid,
  'audit-events': auditEventsGrid,
  'maintenance-requests': maintenanceRequestsGrid,
  'payment-submissions': paymentSubmissionsGrid,
};

export function gridGrammar(id: GridId): GridGrammar {
  return GRIDS[id];
}
