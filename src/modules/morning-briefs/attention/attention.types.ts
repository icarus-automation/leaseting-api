/**
 * What needs attention at a property today, as the attention query returns it.
 * The morning brief and Ask Kit both read this: every item and number either
 * one shows comes from here, never from the model.
 */

export type AttentionKind =
  | 'overdue_bill'
  | 'bill_due_soon'
  | 'payment_review'
  | 'work_order'
  | 'lease_ending'
  | 'parking_shift'
  | 'bill_cancelled';

/** The record an item opens. The client links it only when the viewer may open that record. */
export type AttentionLinkType = 'bill' | 'payment_submission' | 'work_order' | 'lease' | 'parking_shift';

export interface AttentionLink {
  type: AttentionLinkType;
  id: string;
}

/** Why a work order is on the list. Reopened by the tenant after a fix is the urgent one. */
export type WorkOrderReason = 'reopened' | 'not_started' | 'in_progress_long';

/** Amounts are decimal strings ("18000.00") and dates yyyy-mm-dd, so a brief stored as JSON reads back the same. */
export type AttentionFacts =
  | {
      kind: 'overdue_bill';
      billLabel: string;
      unitNo: string;
      residentName: string;
      balance: string;
      dueDate: string;
      daysOverdue: number;
    }
  | {
      kind: 'bill_due_soon';
      billLabel: string;
      unitNo: string;
      residentName: string;
      balance: string;
      dueDate: string;
      daysUntilDue: number;
    }
  | {
      kind: 'payment_review';
      billLabel: string;
      unitNo: string;
      residentName: string;
      amount: string;
      paidOn: string;
      daysWaiting: number;
    }
  | {
      kind: 'work_order';
      requestTitle: string;
      unitNo: string;
      residentName: string;
      reason: WorkOrderReason;
      days: number;
    }
  | {
      kind: 'lease_ending';
      unitNo: string;
      residentName: string;
      endDate: string;
      daysLeft: number;
    }
  | {
      kind: 'bill_cancelled';
      billLabel: string;
      unitNo: string;
      residentName: string;
      amount: string;
      dueDate: string;
      /** The organization's local day it was cancelled. */
      cancelledOn: string;
      daysAgo: number;
      reason: string;
      /** The person who cancelled it, or "Parking pass billing" when the pass cancelled a month itself. */
      cancelledBy: string;
    }
  | {
      kind: 'parking_shift';
      terminalName: string;
      attendantName: string;
      verified: boolean;
      /** Declared less expected cash. Null when nothing was declared. */
      variance: string | null;
      /** Received less declared: what the supervisor's count found. Null until verified. */
      receivedVariance: string | null;
    };

export interface AttentionItem {
  /** Stable across briefs: the record, not its reason, so a bill that turns overdue stays one item. */
  key: string;
  kind: AttentionKind;
  propertyId: string;
  /** Lower comes first. */
  priority: number;
  /** The linked title: the record, named the way its own page names it. */
  title: string;
  link: AttentionLink;
  facts: AttentionFacts;
}

/** The at-a-glance row. Vacant units are counted here, never listed. */
export interface AttentionCounts {
  overdueBills: number;
  overdueAmount: string;
  dueSoonBills: number;
  dueSoonAmount: string;
  paymentReviews: number;
  workOrders: number;
  leasesEnding: number;
  parkingShifts: number;
  /** Bills cancelled in the last RECENT_CANCELLATION_DAYS days, by staff or by parking pass billing. */
  cancelledBills: number;
  vacantUnits: number;
  totalUnits: number;
}

/** Items of one kind past what the list shows, with the page that lists them all. */
export interface AttentionOverflow {
  kind: AttentionKind;
  count: number;
}

export interface PropertyAttention {
  propertyId: string;
  propertyName: string;
  /** The organization's local date the query ran for, yyyy-mm-dd. */
  date: string;
  counts: AttentionCounts;
  /** Most pressing first, at most MAX_ITEMS_PER_KIND of each kind. */
  items: AttentionItem[];
  /** Every item's key, listed or counted in `overflow`. */
  keys: string[];
  overflow: AttentionOverflow[];
}
