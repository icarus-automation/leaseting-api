Lease Linq
Proof of Concept

Software Requirements Specification
Version 1.0 Dec 21, 2024

Software
Requirements
Specification

Version 1.0
Dec 21, 2024

Ace Gabriel P. Pasiliao
09917897907
acegabriel0809@gmail.com

1

Contents

1. Introduction
1.1 Purpose
1.2 Problem
1.3 Project Scope
1.4 Intended Audience

2. Overall Description

2.1 Product Perspective
2.2 User Classes and Characteristics
2.3 Operating Environment

3. Specific requirements
3.1 User Interface
3.1.1 Login
3.1.2 Dashboard
3.1.3 Properties
3.1.4 Properties / :property / :unit
3.1.5 Tenants
3.1.6 Tenants / :profile

4. References

3
3
3
3
4
4
4
6
6
7
7
7
8
9
10
11
12
13

2

1. Introduction

This  section  provides  a  scope  description  and  overview  of  everything  included  in  this  SRS

document.  It  also  describes  the  purpose  of  the  document,  outlines the problem it addresses, and

identifies the intended audience.

1.1 Purpose

Managing  multiple  rental  units  is  often  stressful;  tracking  payments,  monitoring  vacancies,  and

generating  reports  can become overwhelming, and time consuming. Lease Linq was built to solve

this  problem.  Its  purpose  is  to  give  property  managers,  landlords  and  owners  an  efficient  way to

monitor  unit  occupancy,  helping  them  spot  overdue  payments,  save  time   and  efforts,  and  fill

vacancies faster.

1.2 Problem

According to a report by the National Association of Residential Property Managers (NARPM), 90%

of  property  managers  believe  that  lease  management  automation  reduces  errors  and  improves

accuracy.

Without  property  management  software,  generating  reports  such  as  profit  and  loss  statements,

tenant lists, and lease renewals can be time-consuming and prone to errors when created manually.

1.3 Project Scope

Lease Linq will be a web-based application tailored   for property managers, landlords, and owners.

This  system  will  be  designed  to  maximize  productivity  by  providing  tools  that  automate  essential

tasks,  such  as  calculating  total  payables  for  leaseholders,  determining  water  and  electricity  bills,

and generating reports that would otherwise need to be created manually.

More  specifically,  this  system  will  enable  leaseholders  to  communicate  with  property  managers

regarding  maintenance  issues  related  to  their  units  and  facilitate  payment  processing  without the

need  for  face-to-face  interactions.  This  streamlined  approach  aims  to  enhance  efficiency,  reduce

errors, and improve the overall experience for both property managers and tenants.

3

1.4 Intended Audience

This  document  is  intended  to  help  the  development  team  validate  that  they  are building the right

application  and  verify  that  the  features  they  have  built  are  built  correctly.  It  is  also  intended  for

employers  or  clients  who  view  this  document,  demonstrating  that  we  follow  the  Software

Development  Life  Cycle  (SDLC).  Finally,  project  managers can use this document to validate that

the  development  team  is  meeting  the  agreed-upon  requirements  during  their  evaluation  of  the

team’s efforts.

2. Overall Description

This section will give an overview of the whole system. The system will be explained in its context to

show how the system interacts with other systems and introduce the basic functionality of it. At last,

the User Characteristics and Operating Environment for the system will be presented.

2.1 Product Perspective

The  system  will  consist  of  two  repositories:  client-side  and  server-side.  The  client-side  repository

will  be  used  to  display  data  and  allow  users  to  interact  with  the  system,  while  the  server-side

repository will handle requests, process data, and send responses to the client.

The client-side and server-side will communicate seamlessly using RESTful APIs to exchange data.

The server will return structured responses, such as JSON, for easy parsing by the client-side.

The system will utilize a handheld scanning device for staff to input meter readings. This device is

equipped  with  a  built-in  display  and  keypad,  enabling  staff  to  scan  user  details  and  enter  meter

readings efficiently.

4

Figure 2.1.1: The diagram illustrates the process of recording and calculating water bills using the

system.

5

2.2 User Classes and Characteristics

User

Lessee

Description of Use

Frequency of Use

Uses the application to report room

Regular, for monthly

maintenance issues, settle payments, and

payments, and typically when

check recent confirmed payments.

an issue arise

Staff

Uses the application to submit meter

Moderate, depending on the

readings and, if possible, to remind lessees

number of pending payments,

about pending payments.

and billing cycles

Administrator

Uses the application to add tenants, manage

Regular, depending on the

invoices, check reports, input monthly bills,

volume of new tenants,

and manage tenants, sales, expenses, and

invoices, bill inputs, and

contractors.

report tasks.

Figure 2.2.1: Presents user classes and their respective characteristics

2.3 Operating Environment

Since  the  product  will  be  a  web   based  application,  the  software  is  required  to  be  accessible  by

numerous browsers, and different versions of each browser. The browser in which the application is

accessed may be from a desktop computer, or a mobile device.

The  required  browsers  and  versions  of  each  in which the system must be accessible from are as

follows:

●  Google Chrome, latest version

●  Mozilla Firefox, latest version

●  Safari, latest version

●

Internet Explorer, 9+

6

3. Specific requirements

This section contains all of the functional and quality requirements of the system. It gives a detailed

description of the system and all its features.

3.1 User Interface

3.1.1 Login

Figure 3.1.1:  User Login Interface

The  login  page  enables  users  to  sign  in,  granting  access  to  specific  features  while  automatically

determining their role, whether they are staff, administrators, or tenants.

7

3.1.2 Dashboard

Figure 3.1.2:  Dashboard Interface

The  Dashboard  Interface  serves  as  the  central  hub for property managers, offering a streamlined

summary of operations, financial data, and tenant interactions.

8

3.1.3 Properties

The properties page displays a list of the company's owned properties, including:

Figure 3.1.3:  Properties Page Interface

1.  Property Name: The name of each property.

2.  Address: The full address of each property.

3.  Rooms Status:

●  Green: Occupied and payment is settled.

●  Red: Some payments are not yet settled.

●  White: Vacant.

●  Warning Icon: Properties that require maintenance.

Additionally, The "Create New Properties" button is displayed on the Properties page if the company

has acquired new properties that are ready for rent.

9

3.1.4 Properties / :property / :unit

Figure 3.1.4:  Unit Overview Interface in Properties Page

This figure showcases the Unit Overview Interface within the Properties section of the Lease Linq

system.  The  interface  provides  a  detailed  layout  of  a  property's  floor  plan,  highlighting  individual

units  with  color-coded  statuses  (e.g.,  occupied,  vacant,  or  under  maintenance).  The  sidebar

displays specific unit information, including:

●  Unit details (e.g., unit number and size)

●  Tenant personal information (e.g., name, email, and contact details)

●  Rental and utilities overview (e.g., monthly rental, utility dues, and payment status)

●  Lease information (e.g., date of occupancy, lease duration, and due dates)

The  interface  includes  action  buttons  for  printing  and  generating  reports,  enabling  efficient

management and documentation of property-related activities.

10

3.1.5 Tenants

Figure 3.1.5: Tenant Management Interface

Tenant  Management  Interface  provides  an  organized  view  of  tenant  information,  each  tenant's

name is clickable, allowing users to navigate to the respective Tenant Profile Page, where detailed

information  about  the  tenant,  their  lease,  and  payment  history  can  be viewed and managed. The

interface also includes action buttons for editing and deleting tenant information, as well as a New

Tenants button for the quick addition of new tenants.

11

3.1.6 Tenants / :profile

Figure 3.1.6: Tenant Management Interface

This  figure  displays  the  Tenant  Profile Page Interface within the Lease Linq system. The interface

provides a comprehensive view of a tenant's details, it’s designed to centralize tenant-specific data

and streamline interaction between tenants and management.

12

4. References

[1] Simplaq. (2024, March 4). Do your property needs a property management system?

https://www.acronis.com/en-gb/blog/posts/do-you-need-backup-for-windows/

13

