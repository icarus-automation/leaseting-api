# Leaseting Property Management

Leaseting manages residences, leases, charges, and collections for property organizations. Residence Care gives residents a restricted view of their own residence and financial records.

Coding agents: follow the repo rules in [AGENTS.md](AGENTS.md).

## People and access

**Organization**:
The property-management business that owns the properties and financial records in one isolated workspace.
_Avoid_: Company account, tenant

**Staff Member**:
An organization user who operates the administrative web application. Owners and admins may manage collections; ordinary members may view financial records but do not approve, record, or void payments.
_Avoid_: Resident, tenant

**Resident**:
A person recorded as renting a residence under a lease, whether or not that person has portal access.
_Avoid_: User, account, member, tenant

**Resident Account**:
The authenticated identity linked to exactly one resident and intended for Residence Care. A co-resident has a separate resident account.
_Avoid_: Resident, staff account, organization member

**Account Deletion**:
The resident deleting their own resident account from Residence Care. Their login goes; the resident record and everything billed or recorded against it stay with the organization, and staff can give them a new resident account later.
_Avoid_: Erasure, archive, disable

**Residence**:
The unit a resident occupies through a lease and experiences as their home in Residence Care.
_Avoid_: Property, organization

**Lease**:
The agreement connecting one resident to one unit for a defined term, setting the recurring rent obligation and whether Leaseting bills the unit's electricity and water.
_Avoid_: Residence, resident account

## Billing and collections

**Bill**:
A dated amount a resident owes under one billing source for rent, utilities, dues, or another charge.
_Avoid_: Payment, invoice, submission

**Billing Source**:
What a bill is raised under. Today that is always a lease; unit ownerships (condo sales) are planned as a second source.
_Avoid_: Owner, account

**Payment Destination**:
An organization-configured account or wallet, such as GCash or a bank account, to which a resident is instructed to send money.
_Avoid_: Payment method, payment

**Payment Submission**:
A resident's claim that money was sent for one bill, including the entered details and proof, while it awaits a staff decision.
_Avoid_: Payment, receipt

**Proof of Payment**:
The image supplied to support a payment submission, such as a wallet confirmation screenshot or deposit-slip photo.
_Avoid_: Official receipt, payment

**Approval**:
The staff decision that a payment submission is valid and can become a confirmed payment.
_Avoid_: Mark paid, settlement

**Rejection**:
The staff decision that a payment submission cannot be confirmed, accompanied by a reason visible to the resident.
_Avoid_: Deletion, void

**Payment**:
Confirmed money received against one bill and included in collection totals and payment history.
_Avoid_: Payment submission, proof of payment

**Partial Payment**:
A confirmed payment that reduces a bill's balance without fully settling it.
_Avoid_: Deposit, pending payment

**Collection Memo**:
A staff-written account of how a directly collected payment was received when the resident did not submit it through Residence Care.
_Avoid_: Proof of payment, rejection reason

**Void**:
An auditable reversal that excludes a previously confirmed payment from balances while preserving its history and the reason for reversal.
_Avoid_: Delete, reject

**Official Receipt**:
A formal acknowledgement issued after money is confirmed received; it is distinct from the resident's proof of payment.
_Avoid_: Proof of payment, payment submission
